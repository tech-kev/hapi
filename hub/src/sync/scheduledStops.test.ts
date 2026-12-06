import { describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentQuotasResponse } from '@hapi/protocol/apiTypes'
import type { ScheduledStop } from '@hapi/protocol/schemas'
import {
    SCHEDULED_STOPS_FILE,
    ScheduledStopService,
    describeScheduledStopReason,
    quotaConditionMet,
    type ScheduledStopFireReason,
    type ScheduledStopSessionInfo
} from './scheduledStops'

/** SOF-103: geplanter Stopp nach Zeit oder Limit-Verbrauch. */

function quotas(fiveHourUsed: number, weeklyUsed = 10): AgentQuotasResponse {
    return {
        fetchedAt: Date.now(),
        accounts: [{
            agent: 'claude',
            available: true,
            status: 'ok',
            updatedAt: Date.now(),
            buckets: [
                { id: 'claude-five_hour', label: '5h window', window: '5h', usedPercent: fiveHourUsed, remainingPercent: 100 - fiveHourUsed },
                { id: 'claude-seven_day', label: 'Weekly (7d)', window: 'weekly', usedPercent: weeklyUsed, remainingPercent: 100 - weeklyUsed }
            ]
        }]
    }
}

function harness(options: { file?: string | null; startupGraceMs?: number } = {}) {
    const sessions = new Map<string, ScheduledStopSessionInfo>()
    const fired: Array<{ sessionId: string; reason: ScheduledStopFireReason }> = []
    const published: Array<{ sessionId: string; stop: ScheduledStop | null }> = []
    const probes: string[] = []
    let quotaAnswer: (machineId: string) => Promise<AgentQuotasResponse> = async () => quotas(10)
    const service = new ScheduledStopService({
        resolveFile: () => options.file ?? null,
        getSession: (id) => sessions.get(id) ?? null,
        readQuotas: async (machineId) => {
            probes.push(machineId)
            return quotaAnswer(machineId)
        },
        fire: async (sessionId, reason) => { fired.push({ sessionId, reason }) },
        publish: (sessionId, stop) => { published.push({ sessionId, stop }) },
        quotaPollMs: 60_000,
        startupGraceMs: options.startupGraceMs ?? 20
    })
    const addSession = (id: string, info: Partial<ScheduledStopSessionInfo> = {}) => {
        sessions.set(id, { active: true, machineId: 'machine-1', flavor: 'claude', ...info })
    }
    return {
        service, sessions, fired, published, probes, addSession,
        setQuotas: (answer: typeof quotaAnswer) => { quotaAnswer = answer }
    }
}

const settle = async (ms = 10) => { await new Promise((resolve) => setTimeout(resolve, ms)) }

describe('quotaConditionMet', () => {
    it('verbraucht: ab dem Prozentsatz', () => {
        const trigger = { type: 'quota', window: '5h', mode: 'used', percent: 60 } as const
        expect(quotaConditionMet(trigger, 59.9)).toBe(false)
        expect(quotaConditionMet(trigger, 60)).toBe(true)
    })

    it('übrig: sobald nur noch so viel übrig ist', () => {
        const trigger = { type: 'quota', window: '5h', mode: 'remaining', percent: 40 } as const
        expect(quotaConditionMet(trigger, 59)).toBe(false)
        expect(quotaConditionMet(trigger, 60)).toBe(true)
        expect(quotaConditionMet(trigger, 75)).toBe(true)
    })
})

describe('describeScheduledStopReason', () => {
    it('nennt Zeit oder Limit', () => {
        expect(describeScheduledStopReason({ type: 'time' })).toBe('geplante Zeit erreicht')
        expect(describeScheduledStopReason({ type: 'quota', window: '5h', mode: 'used', percent: 60, usedPercent: 61.2 }))
            .toBe('5h-Limit: 61 % verbraucht, Grenze 60 %')
        expect(describeScheduledStopReason({ type: 'quota', window: 'weekly', mode: 'remaining', percent: 40, usedPercent: 60.4 }))
            .toBe('Wochenlimit: nur noch 40 % übrig, Grenze 40 %')
    })
})

describe('ScheduledStopService', () => {
    it('stoppt zur geplanten Zeit, einmal', async () => {
        const h = harness({ startupGraceMs: 0 })
        h.addSession('s1')
        h.service.start()
        const at = Date.now() + 60_000
        h.service.set('s1', { type: 'time', at })
        expect(h.service.get('s1')?.trigger.type).toBe('time')
        await h.service.tick(at - 1)
        expect(h.fired).toEqual([])
        await h.service.tick(at)
        await h.service.tick(at + 5_000)
        expect(h.fired).toEqual([{ sessionId: 's1', reason: { type: 'time' } }])
        expect(h.service.get('s1')).toBeNull()
        expect(h.published.at(-1)).toEqual({ sessionId: 's1', stop: null })
    })

    it('abgebrochen feuert nichts; ein neuer Stopp ersetzt den alten', async () => {
        const h = harness({ startupGraceMs: 0 })
        h.addSession('s1')
        h.service.start()
        const now = Date.now()
        h.service.set('s1', { type: 'time', at: now + 1_000 })
        expect(h.service.cancel('s1')).toBe(true)
        expect(h.service.cancel('s1')).toBe(false)
        h.service.set('s1', { type: 'time', at: now + 1_000 })
        h.service.set('s1', { type: 'time', at: now + 60_000 })
        await h.service.tick(now + 2_000)
        expect(h.fired).toEqual([])
    })

    it('Limit: prüft sofort und stoppt, sobald die Grenze erreicht ist', async () => {
        const h = harness()
        h.addSession('s1')
        h.service.start()
        h.setQuotas(async () => quotas(30))
        h.service.set('s1', { type: 'quota', window: '5h', mode: 'remaining', percent: 40 })
        await settle()
        expect(h.fired).toEqual([])
        // Der Chip zeigt den letzten Stand.
        expect(h.service.get('s1')?.lastReading?.usedPercent).toBe(30)

        h.setQuotas(async () => quotas(61))
        await h.service.pollNow()
        expect(h.fired).toEqual([{
            sessionId: 's1',
            reason: { type: 'quota', window: '5h', mode: 'remaining', percent: 40, usedPercent: 61 }
        }])
        expect(h.service.get('s1')).toBeNull()
    })

    it('der Takt fragt das Limit höchstens alle quotaPollMs ab', async () => {
        const h = harness()
        h.addSession('s1')
        h.service.start()
        h.service.set('s1', { type: 'quota', window: '5h', mode: 'used', percent: 90 })
        await settle()
        h.probes.length = 0
        const now = Date.now()
        await h.service.tick(now)
        await h.service.tick(now + 5_000)
        await h.service.tick(now + 59_000)
        expect(h.probes).toEqual(['machine-1'])
        await h.service.tick(now + 60_000)
        expect(h.probes).toEqual(['machine-1', 'machine-1'])
    })

    it('Wochenlimit wird getrennt vom 5h-Fenster gelesen', async () => {
        const h = harness()
        h.addSession('s1')
        h.service.start()
        h.setQuotas(async () => quotas(90, 20))
        h.service.set('s1', { type: 'quota', window: 'weekly', mode: 'used', percent: 50 })
        await settle()
        expect(h.fired).toEqual([])
        h.setQuotas(async () => quotas(90, 50))
        await h.service.pollNow()
        expect(h.fired.map((entry) => entry.sessionId)).toEqual(['s1'])
    })

    it('fragt pro Maschine einmal, und nicht für Sessions ohne CLI', async () => {
        const h = harness()
        h.addSession('a')
        h.addSession('b')
        h.addSession('offline', { active: false })
        h.addSession('other', { machineId: 'machine-2' })
        h.service.start()
        for (const id of ['a', 'b', 'offline', 'other']) {
            h.service.set(id, { type: 'quota', window: '5h', mode: 'used', percent: 80 })
        }
        await settle()
        h.probes.length = 0
        await h.service.pollNow()
        expect(h.probes.sort()).toEqual(['machine-1', 'machine-2'])
    })

    it('ein Fehler beim Lesen des Limits lässt den Stopp scharf', async () => {
        const h = harness()
        h.addSession('s1')
        h.service.start()
        h.setQuotas(async () => { throw new Error('runner gone') })
        h.service.set('s1', { type: 'quota', window: '5h', mode: 'used', percent: 10 })
        await settle()
        await h.service.pollNow()
        expect(h.fired).toEqual([])
        expect(h.service.get('s1')).not.toBeNull()
    })

    it('folgt einer zusammengeführten Session; eine gelöschte nimmt ihn mit', () => {
        const h = harness()
        h.addSession('old')
        h.service.start()
        h.service.set('old', { type: 'time', at: Date.now() + 60_000 })
        h.service.transfer('old', 'new')
        expect(h.service.get('old')).toBeNull()
        expect(h.service.get('new')?.sessionId).toBe('new')
        h.service.forgetSession('new')
        expect(h.service.get('new')).toBeNull()
    })

    it('übersteht einen Neustart; Fälliges feuert erst nach der Startfrist', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'hapi-scheduled-stops-'))
        try {
            const file = join(dir, SCHEDULED_STOPS_FILE)
            const first = harness({ file })
            first.addSession('due')
            first.addSession('later')
            first.service.start()
            const at = Date.now() + 1_000
            first.service.set('due', { type: 'time', at })
            first.service.set('later', { type: 'quota', window: '5h', mode: 'used', percent: 95 })
            // Der Hub geht weg, bevor der Stopp fällig wird.
            await first.service.flush()
            const saved = JSON.parse(await readFile(file, 'utf8')) as { stops: ScheduledStop[] }
            expect(saved.stops.map((stop) => stop.sessionId).sort()).toEqual(['due', 'later'])

            const second = harness({ file, startupGraceMs: 15_000 })
            second.addSession('due')
            second.addSession('later')
            second.service.start()
            expect(second.service.get('later')?.trigger.type).toBe('quota')
            // Die CLIs bekommen Zeit, sich wieder zu verbinden.
            await second.service.tick(at + 5_000)
            expect(second.fired).toEqual([])
            await second.service.tick(Date.now() + 15_000)
            expect(second.fired).toEqual([{ sessionId: 'due', reason: { type: 'time' } }])
            await second.service.flush()
            const after = JSON.parse(await readFile(file, 'utf8')) as { stops: ScheduledStop[] }
            expect(after.stops.map((stop) => stop.sessionId)).toEqual(['later'])
        } finally {
            await rm(dir, { recursive: true, force: true })
        }
    })
})
