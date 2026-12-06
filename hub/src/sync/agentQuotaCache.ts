import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
    AgentQuotaBucketSchema,
    type AgentQuotaAccount,
    type AgentQuotaBucket,
    type AgentQuotasResponse
} from '@hapi/protocol/apiTypes'
import { AgentFlavorSchema } from '@hapi/protocol/modes'

/**
 * Last successfully probed plan windows per machine and agent (SOF-95).
 *
 * The Runner's quota probe (a short-lived `claude` process) can time out or
 * fail. Without a fallback the clients then lose the 5h reset time, e.g. for
 * "Nach Reset des Session-Limits" in the schedule picker. The hub keeps the
 * windows of the last `ok` probe in memory and in `<HAPI_HOME>/agent-quotas-last.json`
 * and fills them into failed results, marked `stale` with `bucketsUpdatedAt`.
 *
 * A window whose reset already passed is never served from the cache: its
 * usage no longer applies, and Claude starts the next 5h window with the first
 * message after the reset, so the next reset time cannot be derived from it.
 */

const STORED_ACCOUNT_SCHEMA = z.object({
    buckets: z.array(AgentQuotaBucketSchema),
    accountLabel: z.string().nullable().optional(),
    planLabel: z.string().nullable().optional(),
    updatedAt: z.number()
})
type StoredAccount = z.infer<typeof STORED_ACCOUNT_SCHEMA>

const STORED_FILE_SCHEMA = z.object({
    machines: z.record(z.string(), z.record(z.string(), STORED_ACCOUNT_SCHEMA))
})

export const AGENT_QUOTA_CACHE_FILE = 'agent-quotas-last.json'

function bucketKey(bucket: AgentQuotaBucket): string {
    return bucket.window ?? bucket.id
}

function isExpired(bucket: AgentQuotaBucket, now: number): boolean {
    return typeof bucket.resetsAt === 'number' && bucket.resetsAt <= now
}

export class AgentQuotaCache {
    private machines: Map<string, Map<string, StoredAccount>> | null = null
    private writeChain: Promise<void> = Promise.resolve()

    /** `resolveFile` returns null when there is no data dir (tests): memory only. */
    constructor(private readonly resolveFile: () => string | null) {}

    /** Record successful accounts and fill failed ones from the last success. */
    apply(machineId: string, response: AgentQuotasResponse, now: number = Date.now()): AgentQuotasResponse {
        const stored = this.machineEntries(machineId)
        let changed = false
        const accounts = response.accounts.map((account) => {
            if (account.status === 'ok') {
                // `ok` without windows ("updates on the next Claude turn") keeps the old entry.
                if (account.buckets.length > 0) {
                    stored.set(account.agent, {
                        buckets: account.buckets,
                        accountLabel: account.accountLabel ?? null,
                        planLabel: account.planLabel ?? null,
                        updatedAt: account.updatedAt
                    })
                    changed = true
                }
                return account
            }
            if (account.status !== 'error') return account
            return this.fillFromCache(account, stored.get(account.agent), now)
        })
        if (changed) this.persist()
        return { ...response, accounts }
    }

    /**
     * Response for a failed Runner RPC (timeout, runner gone): the last known
     * accounts as `error` + `stale`, or null when nothing usable is cached.
     */
    fallback(machineId: string, error: string, now: number = Date.now()): AgentQuotasResponse | null {
        const stored = this.machineEntries(machineId)
        const accounts: AgentQuotaAccount[] = []
        for (const [agent, entry] of stored) {
            const parsedAgent = AgentFlavorSchema.safeParse(agent)
            if (!parsedAgent.success) continue
            const account = this.fillFromCache({
                agent: parsedAgent.data,
                available: true,
                status: 'error',
                buckets: [],
                note: error,
                updatedAt: now
            }, entry, now)
            if (account.buckets.length > 0) accounts.push(account)
        }
        return accounts.length > 0 ? { accounts, fetchedAt: now } : null
    }

    /**
     * When the last known Claude window that is used up resets (epoch ms), or
     * null when none is (SOF-65: session tasks hold their runs until then).
     * Usage of a window cannot drop before its reset, so a full window from an
     * older probe still holds.
     */
    exhaustedUntil(machineId: string, now: number = Date.now()): number | null {
        const entry = this.load().get(machineId)?.get('claude')
        if (!entry) return null
        let until: number | null = null
        for (const bucket of entry.buckets) {
            if (bucket.usedPercent < 100 || typeof bucket.resetsAt !== 'number' || bucket.resetsAt <= now) continue
            until = Math.max(until ?? 0, bucket.resetsAt)
        }
        return until
    }

    private fillFromCache(account: AgentQuotaAccount, entry: StoredAccount | undefined, now: number): AgentQuotaAccount {
        if (!entry) return account
        // Windows the failed probe still reported (live rate-limit events) win.
        const present = new Set(account.buckets.map(bucketKey))
        const missing = entry.buckets.filter((bucket) => !present.has(bucketKey(bucket)) && !isExpired(bucket, now))
        if (missing.length === 0) return account
        return {
            ...account,
            accountLabel: account.accountLabel ?? entry.accountLabel ?? null,
            planLabel: account.planLabel ?? entry.planLabel ?? null,
            buckets: [...account.buckets, ...missing],
            stale: true,
            bucketsUpdatedAt: entry.updatedAt
        }
    }

    private machineEntries(machineId: string): Map<string, StoredAccount> {
        const machines = this.load()
        let entries = machines.get(machineId)
        if (!entries) {
            entries = new Map()
            machines.set(machineId, entries)
        }
        return entries
    }

    private load(): Map<string, Map<string, StoredAccount>> {
        if (this.machines) return this.machines
        this.machines = new Map()
        const file = this.resolveFile()
        if (!file || !existsSync(file)) return this.machines
        try {
            const parsed = STORED_FILE_SCHEMA.safeParse(JSON.parse(readFileSync(file, 'utf8')))
            if (!parsed.success) return this.machines
            for (const [machineId, agents] of Object.entries(parsed.data.machines)) {
                this.machines.set(machineId, new Map(Object.entries(agents)))
            }
        } catch {
            // Unreadable cache: start empty, the next successful probe rewrites it.
        }
        return this.machines
    }

    private persist(): void {
        const file = this.resolveFile()
        if (!file || !this.machines) return
        const machines: Record<string, Record<string, StoredAccount>> = {}
        for (const [machineId, agents] of this.machines) {
            if (agents.size > 0) machines[machineId] = Object.fromEntries(agents)
        }
        const content = JSON.stringify({ machines }, null, 2)
        this.writeChain = this.writeChain.then(async () => {
            const dir = dirname(file)
            const tmpFile = join(dir, `.${AGENT_QUOTA_CACHE_FILE}.${randomUUID()}.tmp`)
            try {
                await mkdir(dir, { recursive: true, mode: 0o700 })
                await writeFile(tmpFile, content, { mode: 0o600 })
                await rename(tmpFile, file)
                await chmod(file, 0o600).catch(() => {})
            } catch {
                await unlink(tmpFile).catch(() => {})
            }
        })
    }

    /** Resolves once queued file writes are done (tests). */
    async flush(): Promise<void> {
        await this.writeChain
    }
}
