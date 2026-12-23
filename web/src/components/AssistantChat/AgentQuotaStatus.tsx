import { useEffect, useState } from 'react'
import type { AgentQuotaAccount, AgentQuotaBucket, AgentQuotasResponse } from '@hapi/protocol/apiTypes'
import * as Popover from '@radix-ui/react-popover'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAppContext } from '@/lib/app-context'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'

const QUOTA_REFRESH_INTERVAL_MS = 120_000
const COUNTDOWN_TICK_MS = 30_000
// Grace after a reset before re-reading, so the plan API already reports the new window (SOF-191).
const RESET_REFRESH_DELAY_MS = 5_000
// setTimeout overflows above ~24.8 days; later resets are picked up by the regular refetches.
const MAX_TIMER_MS = 2_147_483_647
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const WINDOW_SHORT_LABELS: Record<string, string> = {
    '5h': '5h',
    weekly: '7d'
}

/**
 * The agent's account when it has usable windows: a successful probe, or a
 * failed one the hub filled with the last known windows (SOF-95, `stale`).
 */
function selectQuotaAccount(
    response: AgentQuotasResponse | undefined,
    agentFlavor: string | null | undefined
): AgentQuotaAccount | null {
    if (!response || !agentFlavor) return null
    const account = response.accounts.find((entry) => entry.agent === agentFlavor)
    if (!account) return null
    if (account.status === 'ok' || (account.status === 'error' && account.buckets.length > 0)) return account
    return null
}

/** The account-wide 5h and weekly windows for this agent, in that order. */
export function selectComposerQuotaBuckets(
    response: AgentQuotasResponse | undefined,
    agentFlavor: string | null | undefined
): AgentQuotaBucket[] {
    const account = selectQuotaAccount(response, agentFlavor)
    if (!account) return []
    return Object.keys(WINDOW_SHORT_LABELS).flatMap((window) => {
        const bucket = account.buckets.find((entry) => !entry.group && entry.window === window)
        return bucket ? [bucket] : []
    })
}

/**
 * When the plan accepts prompts again, for the schedule picker: the 5h reset,
 * or the weekly reset when the weekly window is full (SOF-119). Then the 5h
 * window often has no reset at all (0 % used), and an earlier 5h reset would
 * not help anyway. Null when neither is known and ahead.
 */
export function selectLimitResetAt(buckets: AgentQuotaBucket[], now: number): number | null {
    const ahead = (bucket: AgentQuotaBucket | undefined) =>
        bucket?.resetsAt && bucket.resetsAt > now ? bucket.resetsAt : null
    const fiveHour = buckets.find((bucket) => bucket.window === '5h')
    const weekly = buckets.find((bucket) => bucket.window === 'weekly')
    const weeklyReset = weekly && weekly.usedPercent >= 100 ? ahead(weekly) : null
    if (weeklyReset !== null) return Math.max(weeklyReset, ahead(fiveHour) ?? 0)
    return fiveHour?.resetsAt ?? null
}

/** The earliest reset still ahead among these windows, or null (SOF-191). */
export function selectNextResetAt(buckets: AgentQuotaBucket[], now: number): number | null {
    const ahead = buckets.flatMap((bucket) => bucket.resetsAt && bucket.resetsAt > now ? [bucket.resetsAt] : [])
    return ahead.length > 0 ? Math.min(...ahead) : null
}

/**
 * A window whose reset has passed no longer holds its old usage (SOF-191).
 * Until the re-read arrives it shows as empty instead of, say, a red 100 %.
 */
export function clearPassedReset(bucket: AgentQuotaBucket, now: number): AgentQuotaBucket {
    if (!bucket.resetsAt || bucket.resetsAt > now) return bucket
    return { ...bucket, usedPercent: 0, remainingPercent: 100, resetsAt: null }
}

/**
 * The machine's plan quotas, shared by the status chip and the schedule
 * picker. Besides the regular refetch it re-reads them, bypassing the
 * runner's cache, right after the next known window reset (SOF-191), so a
 * just-reset limit does not linger as full for up to two minutes. Returns
 * the query and the moment that reset passed (0 before), so callers can
 * re-render at the reset itself.
 */
function useAgentQuotasQuery(machineId: string, agentFlavor: string | null | undefined) {
    const { api } = useAppContext()
    const queryClient = useQueryClient()
    const query = useQuery({
        queryKey: queryKeys.machineAgentQuotas(machineId),
        queryFn: async () => await api.getMachineAgentQuotas(machineId),
        staleTime: 60_000,
        refetchInterval: QUOTA_REFRESH_INTERVAL_MS,
        retry: false
    })
    const [resetPassedAt, setResetPassedAt] = useState(0)
    // Relative to when the data was read, not to now: a re-render right at the reset must not
    // drop the reset and with it the pending timer. Data read after the reset no longer arms it.
    const nextResetAt = selectNextResetAt(selectComposerQuotaBuckets(query.data, agentFlavor), query.dataUpdatedAt)
    useEffect(() => {
        if (nextResetAt === null) return
        const delay = Math.min(nextResetAt - Date.now() + RESET_REFRESH_DELAY_MS, MAX_TIMER_MS)
        const timer = setTimeout(() => {
            setResetPassedAt(Date.now())
            // fetchQuery joins a fetch already in flight, so the chip and the probe read only once.
            void queryClient.fetchQuery({
                queryKey: queryKeys.machineAgentQuotas(machineId),
                queryFn: async () => await api.getMachineAgentQuotas(machineId, true),
                staleTime: 0,
                retry: false
            }).catch(() => { /* the query's error state covers it */ })
        }, Math.max(0, delay))
        return () => clearTimeout(timer)
    }, [nextResetAt, machineId, api, queryClient])
    return { query, resetPassedAt }
}

/** The two most significant units of a duration: days+hours, hours+minutes, or minutes. */
function durationParts(ms: number): Array<{ unit: 'day' | 'hour' | 'minute'; value: number }> {
    const totalMinutes = Math.max(1, Math.ceil(ms / MINUTE_MS))
    const days = Math.floor(totalMinutes / (DAY_MS / MINUTE_MS))
    const hours = Math.floor((totalMinutes % (DAY_MS / MINUTE_MS)) / 60)
    const minutes = totalMinutes % 60
    const parts = days > 0
        ? [{ unit: 'day' as const, value: days }, { unit: 'hour' as const, value: hours }]
        : hours > 0
            ? [{ unit: 'hour' as const, value: hours }, { unit: 'minute' as const, value: minutes }]
            : [{ unit: 'minute' as const, value: minutes }]
    return parts.filter((part, index) => index === 0 || part.value > 0)
}

/** Compact countdown for the status chip, e.g. `2d14h`, `2h13m`, `35m`. */
export function formatCompactCountdown(ms: number): string {
    const suffix = { day: 'd', hour: 'h', minute: 'm' } as const
    return durationParts(ms).map((part) => `${part.value}${suffix[part.unit]}`).join('')
}

/** Localized countdown for the popover, e.g. `2天14小时`, `2 days 14 hours`. */
export function formatLongCountdown(ms: number, locale: string): string {
    const separator = locale.startsWith('zh') ? '' : ' '
    return durationParts(ms)
        .map((part) => new Intl.NumberFormat(locale, { style: 'unit', unit: part.unit, unitDisplay: 'long' }).format(part.value))
        .join(separator)
}

function quotaToneClass(remainingPercent: number): string {
    if (remainingPercent <= 5) return 'text-red-500'
    if (remainingPercent <= 20) return 'text-amber-500'
    return 'text-[var(--app-hint)]'
}

function quotaBarClass(remainingPercent: number): string {
    if (remainingPercent <= 5) return 'bg-red-500'
    if (remainingPercent <= 20) return 'bg-amber-500'
    return 'bg-[var(--app-link)]'
}

function formatResetTime(timestampMs: number): string {
    return new Intl.DateTimeFormat(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    }).format(new Date(timestampMs))
}

function useNow(intervalMs: number): number {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), intervalMs)
        return () => clearInterval(timer)
    }, [intervalMs])
    return now
}

/** Compact plan-quota readout (5h / 7d used + reset countdown) shown next to the context meter. */
export function AgentQuotaStatus(props: { machineId: string; agentFlavor: string | null | undefined }) {
    const { t, locale } = useTranslation()
    const { query, resetPassedAt } = useAgentQuotasQuery(props.machineId, props.agentFlavor)
    const now = Math.max(useNow(COUNTDOWN_TICK_MS), resetPassedAt)
    // A failed refetch keeps the previous data; hide it rather than show stale numbers.
    const buckets = query.isError
        ? []
        : selectComposerQuotaBuckets(query.data, props.agentFlavor).map((bucket) => clearPassedReset(bucket, now))
    if (buckets.length === 0) return null
    const account = selectQuotaAccount(query.data, props.agentFlavor)
    const staleSince = account?.stale ? account.bucketsUpdatedAt ?? null : null

    const parts = buckets.map((bucket) => {
        const head = `${WINDOW_SHORT_LABELS[bucket.window ?? '']} ${Math.round(bucket.usedPercent)}%`
        return {
            id: bucket.id,
            text: bucket.resetsAt && bucket.resetsAt > now
                ? `${head} (${formatCompactCountdown(bucket.resetsAt - now)})`
                : head
        }
    })
    const summary = parts.map((part) => part.text).join(' · ')
    const minRemaining = Math.min(...buckets.map((bucket) => bucket.remainingPercent))

    return (
        <Popover.Root>
            <Popover.Trigger asChild>
                <button
                    type="button"
                    aria-label={summary}
                    className={`min-w-0 shrink-[1000] cursor-pointer overflow-x-clip text-ellipsis whitespace-nowrap rounded-sm bg-transparent p-0 text-[10px] leading-4 outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)] ${quotaToneClass(minRemaining)}`}
                >
                    {/* When the row is too narrow this chip absorbs the shrinking (flex-shrink 1000 vs the
                        context meter's 1), so the context label keeps its width instead of painting over
                        the chip. overflow-x: clip (not hidden) cuts the chip's own text without turning it
                        into a scroll container, which would move its baseline. */}
                    {/* On sm+ the context meter is an inline-flex whose baseline is its bar's bottom edge;
                        a zero-width bar of the same height gives this chip the same baseline. */}
                    <span className="sm:inline-flex sm:items-center">
                        <span aria-hidden="true" className="hidden h-1 w-0 sm:block" />
                        {/* Narrow status bars only have room for the first (5h) window; the rest stay in the popover. */}
                        {parts.map((part, index) => (
                            <span key={part.id} className={index === 0 ? undefined : 'hidden sm:inline'}>
                                {index === 0 ? part.text : `\u00a0·\u00a0${part.text}`}
                            </span>
                        ))}
                    </span>
                </button>
            </Popover.Trigger>
            <Popover.Portal>
                <Popover.Content
                    side="top"
                    align="start"
                    sideOffset={6}
                    collisionPadding={8}
                    className="z-50 w-[min(18rem,calc(100vw-1rem))] rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 shadow-lg"
                >
                    <div className="flex flex-col gap-3 text-xs leading-tight text-[var(--app-fg)]">
                        {buckets.map((bucket) => (
                            <div key={bucket.id} className="flex flex-col gap-1">
                                <div className="flex items-baseline justify-between gap-2">
                                    <span className="font-medium">{bucket.label}</span>
                                    <span className="text-[var(--app-hint)]">
                                        {t('settings.usage.quotas.used', { used: String(Math.round(bucket.usedPercent)) })}
                                    </span>
                                </div>
                                <div className="h-1.5 overflow-hidden rounded-full bg-[var(--app-subtle-bg)]">
                                    <div
                                        className={`h-full rounded-full ${quotaBarClass(bucket.remainingPercent)}`}
                                        style={{ width: `${Math.max(0, Math.min(100, bucket.usedPercent))}%` }}
                                    />
                                </div>
                                {bucket.resetsAt ? (
                                    <span className="text-[11px] text-[var(--app-hint)]">
                                        {bucket.resetsAt > now
                                            ? t('settings.usage.quotas.resetsIn', { time: formatLongCountdown(bucket.resetsAt - now, locale) })
                                            : t('settings.usage.quotas.resetsSoon')}
                                        {' · '}
                                        {formatResetTime(bucket.resetsAt)}
                                    </span>
                                ) : null}
                            </div>
                        ))}
                        {staleSince ? (
                            <span className="text-[11px] text-[var(--app-hint)]">
                                {t('settings.usage.quotas.staleSince', { time: formatResetTime(staleSince) })}
                            </span>
                        ) : null}
                    </div>
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    )
}

/**
 * Reports when the plan's 5h session limit resets (SOF-35), or the weekly
 * one when that is full (SOF-119), from the same cached quota query the
 * status bar uses. Renders nothing.
 */
export function QuotaResetProbe(props: {
    machineId: string
    agentFlavor: string | null | undefined
    onChange: (resetsAt: number | null) => void
}) {
    const { query } = useAgentQuotasQuery(props.machineId, props.agentFlavor)
    // A failed refetch keeps the last data: a window's reset time does not move,
    // and the picker drops it once it has passed (SOF-95).
    const resetsAt = selectLimitResetAt(selectComposerQuotaBuckets(query.data, props.agentFlavor), Date.now())
    const { onChange } = props
    useEffect(() => {
        onChange(resetsAt)
    }, [resetsAt, onChange])
    return null
}
