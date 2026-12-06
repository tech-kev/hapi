import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { AgentQuotaBucket, AgentQuotasResponse } from '@hapi/protocol/apiTypes'
import {
    ScheduledStopSchema,
    type ScheduledStop,
    type ScheduledStopTrigger
} from '@hapi/protocol/schemas'

/**
 * Scheduled stops (SOF-103): "stop this session at 18:00" or "stop it once the
 * 5h window has only 40 % left". One per session, one-shot: removed as it fires.
 *
 * Kept in memory and in `<HAPI_HOME>/scheduled-stops.json` (no DB table), so an
 * armed stop survives a hub restart. The hub's 5-s tick runs them (`tick`). A
 * time stop that came due while the hub was down fires shortly after the
 * start, once the CLIs had time to reconnect.
 *
 * Quota stops are checked by polling the plan windows of the session's machine
 * (the Runner's quota probe behind `SyncEngine.getAgentQuotas`, with its
 * last-known fallback), one probe per machine per round, and only while the
 * session is connected: an offline session has nothing to stop, its stop
 * stays armed for when it is back.
 */

export const SCHEDULED_STOPS_FILE = 'scheduled-stops.json'
/** How often armed quota stops look at the plan windows. */
export const SCHEDULED_STOP_QUOTA_POLL_MS = 90_000
/** After a hub start, time stops that came due meanwhile wait this long for the CLIs to reconnect. */
export const SCHEDULED_STOP_STARTUP_GRACE_MS = 15_000

const STORED_FILE_SCHEMA = z.object({
    stops: z.array(ScheduledStopSchema)
})

export type ScheduledStopSessionInfo = {
    /** The CLI is connected: there is a process to stop. */
    active: boolean
    machineId: string | null
    flavor: string | null
}

/** Why a stop fired, for the chat message. */
export type ScheduledStopFireReason =
    | { type: 'time' }
    | { type: 'quota'; window: '5h' | 'weekly'; mode: 'used' | 'remaining'; percent: number; usedPercent: number }

export type ScheduledStopDeps = {
    /** null when there is no data dir (tests): memory only. */
    resolveFile: () => string | null
    getSession: (sessionId: string) => ScheduledStopSessionInfo | null
    readQuotas: (machineId: string) => Promise<AgentQuotasResponse>
    /** Stops the session; the stop was already removed. */
    fire: (sessionId: string, reason: ScheduledStopFireReason) => Promise<void>
    publish: (sessionId: string, stop: ScheduledStop | null) => void
    now?: () => number
    quotaPollMs?: number
    startupGraceMs?: number
}

/** The account-wide bucket of a plan window, as the composer's quota chip shows it. */
export function selectQuotaWindow(
    response: AgentQuotasResponse,
    agent: string,
    window: '5h' | 'weekly'
): AgentQuotaBucket | null {
    const account = response.accounts.find((entry) => entry.agent === agent)
    if (!account) return null
    return account.buckets.find((bucket) => !bucket.group && bucket.window === window) ?? null
}

/** Whether a quota trigger's condition holds for a window's usage. */
export function quotaConditionMet(
    trigger: Extract<ScheduledStopTrigger, { type: 'quota' }>,
    usedPercent: number
): boolean {
    if (trigger.mode === 'used') return usedPercent >= trigger.percent
    return 100 - usedPercent <= trigger.percent
}

const WINDOW_LABELS: Record<'5h' | 'weekly', string> = {
    '5h': '5h-Limit',
    weekly: 'Wochenlimit'
}

/**
 * Why the stop fired, in words for the chat line (German, like the ticket
 * asked for), e.g. `5h-Limit: nur noch 39 % übrig, Grenze 40 %`.
 */
export function describeScheduledStopReason(reason: ScheduledStopFireReason): string {
    if (reason.type === 'time') return 'geplante Zeit erreicht'
    const label = WINDOW_LABELS[reason.window]
    const used = Math.round(reason.usedPercent)
    if (reason.mode === 'used') return `${label}: ${used} % verbraucht, Grenze ${reason.percent} %`
    return `${label}: nur noch ${100 - used} % übrig, Grenze ${reason.percent} %`
}

export class ScheduledStopService {
    private readonly stops = new Map<string, ScheduledStop>()
    private polling: Promise<void> | null = null
    /** Stops being carried out right now. */
    private readonly firing = new Set<Promise<void>>()
    private lastQuotaPollAt = 0
    private startedAt: number | null = null
    private writeChain: Promise<void> = Promise.resolve()
    private readonly now: () => number

    constructor(private readonly deps: ScheduledStopDeps) {
        this.now = deps.now ?? Date.now
    }

    /** Load the persisted stops. From here on `tick` runs them. */
    start(): void {
        if (this.startedAt !== null) return
        this.startedAt = this.now()
        for (const stop of this.load()) {
            this.stops.set(stop.sessionId, stop)
        }
    }

    get(sessionId: string): ScheduledStop | null {
        return this.stops.get(sessionId) ?? null
    }

    /** Arm (or replace) the session's stop. A quota stop is checked right away. */
    set(sessionId: string, trigger: ScheduledStopTrigger): ScheduledStop {
        const stop: ScheduledStop = { sessionId, trigger, createdAt: this.now() }
        this.stops.set(sessionId, stop)
        this.persist()
        this.deps.publish(sessionId, stop)
        if (trigger.type === 'quota') void this.checkQuotas([sessionId])
        return stop
    }

    /** Disarm the session's stop. True when one was armed. */
    cancel(sessionId: string): boolean {
        if (!this.stops.has(sessionId)) return false
        this.remove(sessionId)
        return true
    }

    /** The session is gone (deleted): its stop goes with it, without a word. */
    forgetSession(sessionId: string): void {
        if (this.stops.has(sessionId)) this.remove(sessionId)
    }

    /** The session was merged into another one (resume-id rotation): its stop follows, unless that one has its own. */
    transfer(fromSessionId: string, toSessionId: string): void {
        const stop = this.stops.get(fromSessionId)
        if (!stop) return
        this.remove(fromSessionId)
        if (this.stops.has(toSessionId)) return
        const moved: ScheduledStop = { ...stop, sessionId: toSessionId }
        this.stops.set(toSessionId, moved)
        this.persist()
        this.deps.publish(toSessionId, moved)
    }

    /**
     * Run what came due; called from the hub's 5-s tick (like SOF-65's session
     * tasks). Time stops fire once their time passed, but not in the first
     * moments after a hub start: the CLIs need a moment to reconnect. Quota
     * stops look at the plan windows every `quotaPollMs`. Resolves once the
     * stops fired in this round are done (tests).
     */
    async tick(now: number = this.now()): Promise<void> {
        if (this.startedAt === null || this.stops.size === 0) return
        const work: Array<Promise<void>> = []
        if (now >= this.startedAt + (this.deps.startupGraceMs ?? SCHEDULED_STOP_STARTUP_GRACE_MS)) {
            for (const stop of [...this.stops.values()]) {
                if (stop.trigger.type === 'time' && stop.trigger.at <= now) {
                    work.push(this.fire(stop.sessionId, { type: 'time' }))
                }
            }
        }
        if (this.hasQuotaStops() && now - this.lastQuotaPollAt >= (this.deps.quotaPollMs ?? SCHEDULED_STOP_QUOTA_POLL_MS)) {
            this.lastQuotaPollAt = now
            work.push(this.checkQuotas())
        }
        await Promise.all(work)
        await this.settled()
    }

    /** One round of quota checks, now (tests). Resolves once the stops it fired are done. */
    async pollNow(): Promise<void> {
        await this.checkQuotas()
        await this.settled()
    }

    /** Resolves once the stops under way are done. */
    async settled(): Promise<void> {
        while (this.firing.size > 0) await Promise.all([...this.firing])
    }

    /** Resolves once queued file writes are done (tests). */
    async flush(): Promise<void> {
        await this.writeChain
    }

    private remove(sessionId: string): void {
        this.stops.delete(sessionId)
        this.persist()
        this.deps.publish(sessionId, null)
    }

    private fire(sessionId: string, reason: ScheduledStopFireReason): Promise<void> {
        if (!this.stops.has(sessionId)) return Promise.resolve()
        // One-shot: gone before the stop runs, so it can never fire twice.
        this.remove(sessionId)
        const run = this.deps.fire(sessionId, reason).catch((error: unknown) => {
            console.warn('[scheduled-stop] the stop failed', {
                sessionId,
                error: error instanceof Error ? error.message : error
            })
        })
        this.firing.add(run)
        void run.finally(() => this.firing.delete(run))
        return run
    }

    private hasQuotaStops(): boolean {
        for (const stop of this.stops.values()) {
            if (stop.trigger.type === 'quota') return true
        }
        return false
    }

    /** Check the quota stops (all, or `only` these sessions): one probe per machine. */
    private async checkQuotas(only?: string[]): Promise<void> {
        // A round still running (slow probe) is not stacked on.
        if (this.polling) {
            await this.polling
            if (!only) return
        }
        const round = this.checkQuotasOnce(only)
        this.polling = round
        try {
            await round
        } finally {
            if (this.polling === round) this.polling = null
        }
    }

    private async checkQuotasOnce(only?: string[]): Promise<void> {
        const byMachine = new Map<string, Array<{ stop: ScheduledStop; agent: string }>>()
        for (const stop of this.stops.values()) {
            if (stop.trigger.type !== 'quota') continue
            if (only && !only.includes(stop.sessionId)) continue
            const session = this.deps.getSession(stop.sessionId)
            if (!session || !session.active || !session.machineId) continue
            const list = byMachine.get(session.machineId) ?? []
            list.push({ stop, agent: session.flavor ?? 'claude' })
            byMachine.set(session.machineId, list)
        }
        for (const [machineId, entries] of byMachine) {
            let response: AgentQuotasResponse
            try {
                response = await this.deps.readQuotas(machineId)
            } catch {
                // Not readable now (runner gone, probe failed with nothing cached): next round.
                continue
            }
            for (const { stop, agent } of entries) {
                const current = this.stops.get(stop.sessionId)
                // Changed or cancelled while the probe ran.
                if (current !== stop || stop.trigger.type !== 'quota') continue
                const bucket = selectQuotaWindow(response, agent, stop.trigger.window)
                if (!bucket) continue
                if (quotaConditionMet(stop.trigger, bucket.usedPercent)) {
                    void this.fire(stop.sessionId, {
                        type: 'quota',
                        window: stop.trigger.window,
                        mode: stop.trigger.mode,
                        percent: stop.trigger.percent,
                        usedPercent: bucket.usedPercent
                    })
                    continue
                }
                // The chip shows where the window stands; only a change is worth an event.
                if (stop.lastReading?.usedPercent !== bucket.usedPercent) {
                    const updated: ScheduledStop = { ...stop, lastReading: { usedPercent: bucket.usedPercent, at: this.now() } }
                    this.stops.set(stop.sessionId, updated)
                    this.persist()
                    this.deps.publish(stop.sessionId, updated)
                }
            }
        }
    }

    private load(): ScheduledStop[] {
        const file = this.deps.resolveFile()
        if (!file || !existsSync(file)) return []
        try {
            const parsed = STORED_FILE_SCHEMA.safeParse(JSON.parse(readFileSync(file, 'utf8')))
            return parsed.success ? parsed.data.stops : []
        } catch {
            return []
        }
    }

    private persist(): void {
        const file = this.deps.resolveFile()
        if (!file) return
        const content = JSON.stringify({ stops: [...this.stops.values()] }, null, 2)
        this.writeChain = this.writeChain.then(async () => {
            const dir = dirname(file)
            const tmpFile = join(dir, `.${SCHEDULED_STOPS_FILE}.${randomUUID()}.tmp`)
            try {
                await mkdir(dir, { recursive: true, mode: 0o700 })
                await writeFile(tmpFile, content, { mode: 0o600 })
                await rename(tmpFile, file)
                await chmod(file, 0o600).catch(() => {})
            } catch (error) {
                await unlink(tmpFile).catch(() => {})
                console.warn('[scheduled-stop] could not save the scheduled stops', {
                    error: error instanceof Error ? error.message : error
                })
            }
        })
    }
}
