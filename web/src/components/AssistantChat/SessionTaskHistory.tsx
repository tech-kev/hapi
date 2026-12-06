import type { ApiClient } from '@/api/client'
import { useSessionTaskHistory } from '@/hooks/queries/useSessionTasks'
import { formatScheduledTime } from '@/lib/scheduledTime'
import { useTranslation } from '@/lib/use-translation'

/** Run details with their own wording; error codes use `tasks.error.*`. */
const REASON_KEYS = new Set(['session_busy', 'previous_prompt_waiting', 'quota_exhausted'])

/** What the session's tasks did (SOF-65); fetched only while shown. */
export function SessionTaskHistory(props: { api: ApiClient; sessionId: string }) {
    const { t } = useTranslation()
    const { runs, isLoading, error } = useSessionTaskHistory(props.api, props.sessionId, true)

    if (isLoading) return <p className="text-xs text-[var(--app-hint)]">{t('tasks.history.loading')}</p>
    if (error) return <p className="text-xs text-red-500">{t('tasks.history.failed')}</p>
    if (runs.length === 0) return <p className="text-xs text-[var(--app-hint)]">{t('tasks.history.empty')}</p>

    return (
        <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto" data-testid="session-task-history">
            {runs.map((run) => {
                const label = run.outcome === 'sent'
                    ? t('tasks.history.sent')
                    : run.outcome === 'skipped'
                        ? t('tasks.history.skipped')
                        : run.outcome === 'failed'
                            ? t('tasks.history.failedRun')
                            : t('tasks.history.cancelled')
                const reason = run.detail
                    ? REASON_KEYS.has(run.detail) ? t(`tasks.reason.${run.detail}`) : t(`tasks.error.${run.detail}`)
                    : null
                const taken = run.outcome === 'sent'
                    ? run.takenAt !== null
                        ? t('tasks.history.taken', { time: formatScheduledTime(run.takenAt) })
                        : t('tasks.history.waiting')
                    : null
                return (
                    <li key={run.id} className="rounded-md bg-[var(--app-secondary-bg)] px-2 py-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2 text-[var(--app-hint)]">
                            <span className={run.outcome === 'failed' ? 'font-medium text-[var(--app-warning-text)]' : 'font-medium text-[var(--app-fg)]'}>
                                {label}{run.runNumber !== null ? ` #${run.runNumber}` : ''}
                            </span>
                            <span>{formatScheduledTime(run.recordedAt)}</span>
                        </div>
                        {run.preview ? <p className="mt-0.5 line-clamp-2 break-words text-[var(--app-fg)]">{run.preview}</p> : null}
                        {reason || taken ? (
                            <p className="mt-0.5 text-[var(--app-hint)]">{[taken, reason].filter(Boolean).join(' · ')}</p>
                        ) : null}
                    </li>
                )
            })}
        </ul>
    )
}
