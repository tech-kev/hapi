import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentQuotaAccount, AgentQuotaBucket, AgentQuotasResponse } from '@hapi/protocol/apiTypes'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { AGENT_QUOTA_CACHE_FILE, AgentQuotaCache } from './agentQuotaCache'
import { RpcGateway } from './rpcGateway'
import { SyncEngine } from './syncEngine'

const HOUR = 3_600_000
const NOW = 1_800_000_000_000

function bucket(window: '5h' | 'weekly', resetsAt: number | null, usedPercent = 40): AgentQuotaBucket {
    return {
        id: window === '5h' ? 'claude-five_hour' : 'claude-seven_day',
        label: window === '5h' ? '5h window' : 'Weekly (7d)',
        group: null,
        window,
        usedPercent,
        remainingPercent: 100 - usedPercent,
        resetsAt
    }
}

function okResponse(buckets: AgentQuotaBucket[], updatedAt = NOW): AgentQuotasResponse {
    return {
        fetchedAt: updatedAt,
        accounts: [{
            agent: 'claude',
            available: true,
            status: 'ok',
            accountLabel: 'kevin@example.com',
            planLabel: 'Max',
            buckets,
            updatedAt
        }]
    }
}

function errorResponse(buckets: AgentQuotaBucket[] = [], updatedAt = NOW + HOUR): AgentQuotasResponse {
    return {
        fetchedAt: updatedAt,
        accounts: [{
            agent: 'claude',
            available: true,
            status: 'error',
            buckets,
            note: 'Claude status probe timed out',
            updatedAt
        }]
    }
}

function claude(response: AgentQuotasResponse | null): AgentQuotaAccount {
    const account = response?.accounts.find((entry) => entry.agent === 'claude')
    if (!account) throw new Error('no claude account')
    return account
}

describe('AgentQuotaCache (SOF-95)', () => {
    const dirs: string[] = []
    afterEach(() => {
        for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    })
    function tempFile(): string {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-quota-cache-'))
        dirs.push(dir)
        return join(dir, AGENT_QUOTA_CACHE_FILE)
    }

    it('passes successful results through unchanged', () => {
        const cache = new AgentQuotaCache(() => null)
        const response = okResponse([bucket('5h', NOW + 2 * HOUR)])
        expect(cache.apply('m1', response, NOW)).toEqual(response)
    })

    it('fills a failed probe with the last successful windows, marked stale', () => {
        const cache = new AgentQuotaCache(() => null)
        cache.apply('m1', okResponse([bucket('5h', NOW + 2 * HOUR), bucket('weekly', NOW + 50 * HOUR)]), NOW)

        const account = claude(cache.apply('m1', errorResponse(), NOW + HOUR))
        expect(account.status).toBe('error')
        expect(account.note).toBe('Claude status probe timed out')
        expect(account.stale).toBe(true)
        expect(account.bucketsUpdatedAt).toBe(NOW)
        expect(account.accountLabel).toBe('kevin@example.com')
        expect(account.buckets.map((entry) => [entry.window, entry.resetsAt])).toEqual([
            ['5h', NOW + 2 * HOUR],
            ['weekly', NOW + 50 * HOUR]
        ])
    })

    it('keeps windows the failed probe still reported from live rate-limit events', () => {
        const cache = new AgentQuotaCache(() => null)
        cache.apply('m1', okResponse([bucket('5h', NOW + 2 * HOUR, 10), bucket('weekly', NOW + 50 * HOUR)]), NOW)

        const live = bucket('5h', NOW + 3 * HOUR, 80)
        const account = claude(cache.apply('m1', errorResponse([live]), NOW + HOUR))
        expect(account.buckets).toEqual([live, bucket('weekly', NOW + 50 * HOUR)])
        expect(account.stale).toBe(true)
    })

    it('does not serve windows whose reset already passed', () => {
        const cache = new AgentQuotaCache(() => null)
        cache.apply('m1', okResponse([bucket('5h', NOW + HOUR), bucket('weekly', NOW + 50 * HOUR)]), NOW)

        const account = claude(cache.apply('m1', errorResponse(), NOW + 2 * HOUR))
        expect(account.buckets.map((entry) => entry.window)).toEqual(['weekly'])

        const later = claude(cache.apply('m1', errorResponse(), NOW + 60 * HOUR))
        expect(later.buckets).toEqual([])
        expect(later.stale).toBeUndefined()
    })

    it('keeps the cache when a successful probe has no windows yet', () => {
        const cache = new AgentQuotaCache(() => null)
        cache.apply('m1', okResponse([bucket('5h', NOW + 2 * HOUR)]), NOW)
        cache.apply('m1', okResponse([], NOW + 10), NOW + 10)
        expect(claude(cache.apply('m1', errorResponse(), NOW + HOUR)).buckets).toHaveLength(1)
    })

    it('keeps machines apart and answers a failed RPC from the cache', () => {
        const cache = new AgentQuotaCache(() => null)
        cache.apply('m1', okResponse([bucket('5h', NOW + 2 * HOUR)]), NOW)

        expect(cache.fallback('m2', 'RPC timeout', NOW + HOUR)).toBeNull()
        const fallback = cache.fallback('m1', 'RPC timeout', NOW + HOUR)
        const account = claude(fallback)
        expect(account.status).toBe('error')
        expect(account.note).toBe('RPC timeout')
        expect(account.stale).toBe(true)
        expect(account.buckets.map((entry) => entry.resetsAt)).toEqual([NOW + 2 * HOUR])
        expect(cache.fallback('m1', 'RPC timeout', NOW + 3 * HOUR)).toBeNull()
    })

    it('persists the last success across hub restarts', async () => {
        const file = tempFile()
        const first = new AgentQuotaCache(() => file)
        first.apply('m1', okResponse([bucket('5h', NOW + 2 * HOUR)]), NOW)
        await first.flush()
        expect(existsSync(file)).toBe(true)
        expect(statSync(file).mode & 0o777).toBe(0o600)

        const second = new AgentQuotaCache(() => file)
        const account = claude(second.apply('m1', errorResponse(), NOW + HOUR))
        expect(account.stale).toBe(true)
        expect(account.buckets.map((entry) => entry.resetsAt)).toEqual([NOW + 2 * HOUR])
    })

    it('ignores an unreadable cache file', async () => {
        const file = tempFile()
        await Bun.write(file, '{not json')
        const cache = new AgentQuotaCache(() => file)
        expect(claude(cache.apply('m1', errorResponse(), NOW)).buckets).toEqual([])
    })
})

describe('SyncEngine.getAgentQuotas falls back to the last success (SOF-95)', () => {
    it('serves cached windows when the probe or the RPC fails', async () => {
        const engine = new SyncEngine(new Store(':memory:'), { of: () => ({ to: () => ({ emit: () => {} }) }) } as never, new RpcRegistry(), { broadcast() {} } as never)
        const dataDir = mkdtempSync(join(tmpdir(), 'hapi-quota-engine-'))
        engine.setSettingsDataDirForTests(dataDir)
        const resetsAt = Date.now() + 2 * HOUR
        const rpc = spyOn(RpcGateway.prototype, 'getAgentQuotas')
        try {
            rpc.mockResolvedValueOnce(okResponse([bucket('5h', resetsAt)], Date.now()))
            expect(claude(await engine.getAgentQuotas('m1')).stale).toBeUndefined()

            rpc.mockResolvedValueOnce(errorResponse([], Date.now()))
            const stale = claude(await engine.getAgentQuotas('m1'))
            expect(stale.stale).toBe(true)
            expect(stale.buckets[0]?.resetsAt).toBe(resetsAt)

            rpc.mockRejectedValueOnce(new Error('RPC call timed out'))
            const fallback = claude(await engine.getAgentQuotas('m1'))
            expect(fallback.note).toBe('RPC call timed out')
            expect(fallback.buckets[0]?.resetsAt).toBe(resetsAt)

            rpc.mockRejectedValueOnce(new Error('RPC call timed out'))
            await expect(engine.getAgentQuotas('m2')).rejects.toThrow('RPC call timed out')
        } finally {
            rpc.mockRestore()
            engine.stop()
            rmSync(dataDir, { recursive: true, force: true })
        }
    })
})

describe('AgentQuotaCache.exhaustedUntil (SOF-65)', () => {
    it('answers the reset of a used-up window and nothing once it passed', () => {
        const cache = new AgentQuotaCache(() => null)
        cache.apply('m1', okResponse([bucket('5h', NOW + HOUR, 100), bucket('weekly', NOW + 50 * HOUR, 60)]), NOW)
        expect(cache.exhaustedUntil('m1', NOW)).toBe(NOW + HOUR)
        expect(cache.exhaustedUntil('m1', NOW + HOUR + 1)).toBeNull()
        expect(cache.exhaustedUntil('other', NOW)).toBeNull()
    })

    it('is null while there is quota left', () => {
        const cache = new AgentQuotaCache(() => null)
        cache.apply('m1', okResponse([bucket('5h', NOW + HOUR, 99)]), NOW)
        expect(cache.exhaustedUntil('m1', NOW)).toBeNull()
    })
})
