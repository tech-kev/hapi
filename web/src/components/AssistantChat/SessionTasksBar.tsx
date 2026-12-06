import { useEffect, useState } from 'react'
import type { SessionTask, UpdateSessionTaskRequest } from '@hapi/protocol'
import { useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'
import {
    describeTaskProgress,
    describeTaskSchedule,
    describeTaskStatus,
    nextTaskPromptText
} from '@/lib/sessionTasks'
import { SessionTaskForm, type SessionTaskFormValues } from './SessionTaskForm'

function RepeatIcon() {
    return (
        <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
            <path d="M3 6.5A4.5 4.5 0 0 1 11.2 4M13 9.5A4.5 4.5 0 0 1 4.8 12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <path d="M11.5 1.8v2.5H9M4.5 14.2v-2.5H7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    )
}

function QueueIcon() {
    return (
        <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
            <path d="M3 4h10M3 8h10M3 12h6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
    )
}

function PauseIcon() {
    return (
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" fill="currentColor">
            <rect x="4" y="3" width="2.6" height="10" rx="0.8" />
            <rect x="9.4" y="3" width="2.6" height="10" rx="0.8" />
        </svg>
    )
}

function PlayIcon() {
    return (
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" fill="currentColor">
            <path d="M5 3.2v9.6a.6.6 0 0 0 .9.5l7.4-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5Z" />
        </svg>
    )
}

function RunNowIcon() {
    return (
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3.5 3.5 9 8l-5.5 4.5v-9Z" />
            <path d="M12 3.5v9" />
        </svg>
    )
}

function EditIcon() {
    return (
        <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
            <path d="M11.5 2.5a1.414 1.414 0 0 1 2 2L5 13H3v-2L11.5 2.5Z" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    )
}

function DeleteIcon() {
    return (
        <svg viewBox="0 0 16 16" fill="none" className="h-3.5 w-3.5" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
    )
}

const iconButton = 'flex h-6 min-w-6 items-center justify-center rounded px-1 text-xs text-[var(--app-hint)] transition-colors hover:bg-[var(--app-border)] hover:text-[var(--app-fg)] disabled:cursor-not-allowed disabled:opacity-40 [@media(pointer:coarse)]:h-8 [@media(pointer:coarse)]:min-w-8'

/** Edit request from the inline form: only what changed. */
export function buildTaskUpdate(task: SessionTask, values: SessionTaskFormValues): UpdateSessionTaskRequest | null {
    const update: UpdateSessionTaskRequest = {}
    if (values.intervalMs !== task.intervalMs) update.intervalMs = values.intervalMs
    if (task.kind === 'repeat') {
        if (values.text !== task.items[0]?.text) update.text = values.text
        if (values.maxRuns !== task.maxRuns) update.maxRuns = values.maxRuns
    } else {
        const unsent = task.items.slice(task.runCount + (task.pending ? 1 : 0)).map((item) => item.text)
        if (values.items.length !== unsent.length || values.items.some((text, i) => text !== unsent[i])) {
            update.items = values.items.map((text) => ({ text }))
        }
    }
    return Object.keys(update).length > 0 ? update : null
}

/**
 * Bar above the composer with the session's repeat and queue tasks (SOF-65):
 * kind, schedule, progress, next prompt and status, with pause/resume, run
 * now, edit and delete. Hidden while the session has no task.
 */
export function SessionTasksBar(props: {
    api: ApiClient
    sessionId: string
    tasks: readonly SessionTask[]
    sessionBusy: boolean
}) {
    const { t } = useTranslation()
    const queryClient = useQueryClient()
    const [editingId, setEditingId] = useState<string | null>(null)
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
    const [busyId, setBusyId] = useState<string | null>(null)
    const [notice, setNotice] = useState<string | null>(null)
    const [, setTick] = useState(0)
    const now = Date.now()

    // Keep "next run in …" fresh.
    useEffect(() => {
        if (props.tasks.length === 0) return
        const timer = setInterval(() => setTick((tick) => tick + 1), 30_000)
        return () => clearInterval(timer)
    }, [props.tasks.length])

    useEffect(() => {
        if (editingId && !props.tasks.some((task) => task.id === editingId)) setEditingId(null)
    }, [editingId, props.tasks])

    if (props.tasks.length === 0) return null

    const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.sessionTasks(props.sessionId) })

    const run = async (taskId: string, action: () => Promise<string | null | void>) => {
        setBusyId(taskId)
        setNotice(null)
        try {
            const message = await action()
            if (message) setNotice(message)
        } catch (error) {
            setNotice(t('tasks.actionFailed', { error: error instanceof Error ? error.message : String(error) }))
        } finally {
            setBusyId(null)
            void refresh()
        }
    }

    return (
        <div className="mx-auto w-full max-w-content" data-testid="session-tasks-bar">
            <div className="px-3 pb-0 pt-2 text-sm">
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-[var(--app-hint)]">
                    <RepeatIcon />
                    <span>{t('tasks.bar.title')}</span>
                </div>
                {notice ? (
                    <p role="status" className="mb-1.5 text-xs text-[var(--app-warning-text)]">{notice}</p>
                ) : null}
                <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto" aria-label={t('tasks.bar.title')}>
                    {props.tasks.map((task) => {
                        const status = describeTaskStatus(task, { now, sessionBusy: props.sessionBusy }, t)
                        const prompt = nextTaskPromptText(task)
                        const disabled = busyId === task.id
                        return (
                            <li key={task.id} className="rounded-lg bg-[var(--app-secondary-bg)] px-3 py-2 shadow-sm" data-testid="session-task-row">
                                <div className="flex items-start gap-2">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-[var(--app-hint)]">
                                            {task.kind === 'repeat' ? <RepeatIcon /> : <QueueIcon />}
                                            <span className="font-medium text-[var(--app-fg)]">{t(`tasks.kind.${task.kind}`)}</span>
                                            <span>· {describeTaskSchedule(task, t)}</span>
                                            <span>· {describeTaskProgress(task, t)}</span>
                                        </div>
                                        {prompt ? (
                                            <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-[var(--app-fg)]">{prompt}</p>
                                        ) : null}
                                        <p className={`mt-0.5 text-xs ${status.tone === 'warning' ? 'text-[var(--app-warning-text)]' : 'text-[var(--app-hint)]'}`}>
                                            {status.text}
                                        </p>
                                    </div>
                                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-0.5">
                                        <button
                                            type="button"
                                            className={iconButton}
                                            disabled={disabled}
                                            aria-label={task.paused ? t('tasks.action.resume') : t('tasks.action.pause')}
                                            title={task.paused ? t('tasks.action.resume') : t('tasks.action.pause')}
                                            onClick={() => void run(task.id, async () => {
                                                const result = await props.api.updateSessionTask(props.sessionId, task.id, { paused: !task.paused })
                                                return !task.paused && result.task.pending ? t('tasks.pauseNotWithdrawn') : null
                                            })}
                                        >
                                            {task.paused ? <PlayIcon /> : <PauseIcon />}
                                        </button>
                                        <button
                                            type="button"
                                            className={iconButton}
                                            disabled={disabled || task.pending}
                                            aria-label={t('tasks.action.runNow')}
                                            title={t('tasks.action.runNow')}
                                            onClick={() => void run(task.id, async () => {
                                                await props.api.runSessionTaskNow(props.sessionId, task.id)
                                            })}
                                        >
                                            <RunNowIcon />
                                        </button>
                                        <button
                                            type="button"
                                            className={iconButton}
                                            disabled={disabled}
                                            aria-label={t('tasks.action.edit')}
                                            title={t('tasks.action.edit')}
                                            onClick={() => setEditingId(editingId === task.id ? null : task.id)}
                                        >
                                            <EditIcon />
                                        </button>
                                        <button
                                            type="button"
                                            className={iconButton}
                                            disabled={disabled}
                                            aria-label={t('tasks.action.delete')}
                                            title={t('tasks.action.delete')}
                                            onClick={() => setConfirmDeleteId(confirmDeleteId === task.id ? null : task.id)}
                                        >
                                            <DeleteIcon />
                                        </button>
                                    </div>
                                </div>
                                {confirmDeleteId === task.id ? (
                                    <div className="mt-1.5 flex items-center gap-2 text-xs">
                                        <span className="text-[var(--app-fg)]">{t('tasks.deleteQuestion')}</span>
                                        <button
                                            type="button"
                                            disabled={disabled}
                                            className="rounded-md bg-red-500 px-2 py-0.5 font-medium text-white hover:bg-red-600 disabled:opacity-40"
                                            onClick={() => void run(task.id, async () => {
                                                const result = await props.api.deleteSessionTask(props.sessionId, task.id)
                                                setConfirmDeleteId(null)
                                                if (result.prompt === 'taken') return t('tasks.deleted.taken')
                                                if (result.prompt === 'unconfirmed') return t('tasks.deleted.unconfirmed')
                                                return null
                                            })}
                                        >
                                            {t('tasks.action.confirmDelete')}
                                        </button>
                                        <button
                                            type="button"
                                            className="rounded-md px-2 py-0.5 text-[var(--app-hint)] hover:bg-[var(--app-border)]"
                                            onClick={() => setConfirmDeleteId(null)}
                                        >
                                            {t('tasks.form.cancel')}
                                        </button>
                                    </div>
                                ) : null}
                                {editingId === task.id ? (
                                    <div className="mt-2 border-t border-[var(--app-border)] pt-2">
                                        <SessionTaskForm
                                            kind={task.kind}
                                            mode="edit"
                                            initialText={task.kind === 'repeat' ? task.items[0]?.text : undefined}
                                            initialItems={task.kind === 'queue'
                                                ? task.items.slice(task.runCount + (task.pending ? 1 : 0)).map((item) => item.text)
                                                : undefined}
                                            initialIntervalMs={task.intervalMs}
                                            initialMaxRuns={task.maxRuns}
                                            onCancel={() => setEditingId(null)}
                                            onSubmit={async (values) => {
                                                const update = buildTaskUpdate(task, values)
                                                if (update) await props.api.updateSessionTask(props.sessionId, task.id, update)
                                                setEditingId(null)
                                                void refresh()
                                            }}
                                        />
                                    </div>
                                ) : null}
                            </li>
                        )
                    })}
                </ul>
            </div>
        </div>
    )
}
