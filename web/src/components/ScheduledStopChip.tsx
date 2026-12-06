import type { ScheduledStop } from '@hapi/protocol/schemas'
import { useTranslation } from '@/lib/use-translation'

type Translate = ReturnType<typeof useTranslation>['t']

function formatStopTime(at: number, now: number): string {
    const date = new Date(at)
    const sameDay = new Date(now).toDateString() === date.toDateString()
    return sameDay
        ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : date.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** What the armed stop waits for, in one short line, e.g. „Stoppt bei 5h ≤ 40 % übrig · jetzt 66 % übrig“. */
export function describeScheduledStop(stop: ScheduledStop, t: Translate, now: number = Date.now()): string {
    const trigger = stop.trigger
    if (trigger.type === 'time') return t('scheduledStop.chipTime', { time: formatStopTime(trigger.at, now) })
    const window = t(trigger.window === '5h' ? 'scheduledStop.window5hShort' : 'scheduledStop.windowWeeklyShort')
    const head = t(trigger.mode === 'used' ? 'scheduledStop.chipUsed' : 'scheduledStop.chipRemaining', {
        window,
        percent: String(trigger.percent)
    })
    const used = stop.lastReading?.usedPercent
    if (typeof used !== 'number') return head
    const reading = trigger.mode === 'used'
        ? t('scheduledStop.chipReadingUsed', { value: String(Math.round(used)) })
        : t('scheduledStop.chipReadingLeft', { value: String(Math.round(100 - used)) })
    return `${head} · ${reading}`
}

function StopSquareIcon() {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <rect x="5" y="5" width="14" height="14" rx="2" />
        </svg>
    )
}

/**
 * Der scharfe geplante Stopp einer Session (SOF-103), unter dem Kopf der
 * Session: was er abwartet, antippen zum Ändern, × zum Aufheben.
 */
export function ScheduledStopChip(props: {
    stop: ScheduledStop
    onOpen: () => void
    onCancel: () => void
    cancelling?: boolean
}) {
    const { t } = useTranslation()
    const label = describeScheduledStop(props.stop, t)
    return (
        <div
            data-testid="scheduled-stop-chip"
            className="inline-flex max-w-full items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 pl-2.5 pr-1 text-xs text-amber-700 dark:text-amber-300"
        >
            <button
                type="button"
                onClick={props.onOpen}
                className="inline-flex min-w-0 items-center gap-1.5 py-0.5 hover:underline"
                title={t('scheduledStop.menuChange')}
            >
                <StopSquareIcon />
                <span className="truncate">{label}</span>
            </button>
            <button
                type="button"
                onClick={props.onCancel}
                disabled={props.cancelling}
                aria-label={t('scheduledStop.cancel')}
                title={t('scheduledStop.cancel')}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full hover:bg-amber-500/20 disabled:opacity-50"
            >
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                </svg>
            </button>
        </div>
    )
}
