import * as Popover from '@radix-ui/react-popover'
import { useEffect, useState, type ReactNode } from 'react'
import { formatDuration } from '@/chat/presentation'
import type { SessionStatusTerminal } from '@/chat/sessionStatus'
import type { AgentOutputTarget } from '@/components/AgentOutputDialog'
import { useTranslation } from '@/lib/use-translation'

/**
 * Running background tasks behind the "N background tasks running" status
 * (SOF-49): what runs, since when, and a button to stop each one.
 */

const KNOWN_TYPES = new Set(['local_bash', 'local_agent', 'remote_agent'])

export function backgroundTaskTypeKey(type: string): string {
    if (KNOWN_TYPES.has(type)) return `backgroundTasks.type.${type}`
    if (type.startsWith('monitor')) return 'backgroundTasks.type.monitor'
    return 'backgroundTasks.type.other'
}

function TaskRow(props: {
    task: SessionStatusTerminal
    now: number
    onStop?: (taskId: string) => Promise<void>
    onOpen?: () => void
}) {
    const { t } = useTranslation()
    const [stopping, setStopping] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const { task } = props
    const elapsed = task.startedAt !== null && task.startedAt > 0
        ? formatDuration(Math.max(0, props.now - task.startedAt))
        : null
    const meta = [t(backgroundTaskTypeKey(task.type)), task.cwd, elapsed].filter(Boolean).join(' · ')

    const stop = async () => {
        if (!props.onStop || !task.id) return
        setStopping(true)
        setError(null)
        try {
            await props.onStop(task.id)
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
            setStopping(false)
        }
    }

    return (
        <div className="flex min-w-0 items-start gap-2 rounded px-2 py-1.5" data-testid="background-task-row">
            <div className="min-w-0 flex-1">
                <code className="block overflow-hidden text-ellipsis whitespace-nowrap text-xs text-[var(--app-fg)]" title={task.command}>
                    {task.command}
                </code>
                <div className="overflow-hidden text-ellipsis whitespace-nowrap text-[11px] text-[var(--app-hint)]">
                    {meta}
                </div>
                {error ? (
                    <div className="break-words text-[11px] text-red-500">
                        {t('backgroundTasks.stopFailed', { error })}
                    </div>
                ) : null}
            </div>
            {props.onOpen ? (
                <button
                    type="button"
                    onClick={props.onOpen}
                    title={t('agentOutput.open')}
                    className="shrink-0 rounded border border-[var(--app-border)] px-2 py-0.5 text-xs text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]"
                >
                    {t('agentOutput.show')}
                </button>
            ) : null}
            {props.onStop && task.id ? (
                <button
                    type="button"
                    disabled={stopping}
                    onClick={() => { void stop() }}
                    className="shrink-0 rounded border border-[var(--app-border)] px-2 py-0.5 text-xs text-red-500 hover:bg-[var(--app-subtle-bg)] disabled:cursor-default disabled:opacity-60"
                >
                    {stopping ? t('backgroundTasks.stopping') : t('backgroundTasks.stop')}
                </button>
            ) : null}
        </div>
    )
}

export function BackgroundTasksPopover(props: {
    tasks: readonly SessionStatusTerminal[]
    onStop?: (taskId: string) => Promise<void>
    onOpenAgent?: (target: AgentOutputTarget) => void
    children: ReactNode
}) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const [now, setNow] = useState(() => Date.now())

    useEffect(() => {
        if (!open) return
        setNow(Date.now())
        const timer = window.setInterval(() => setNow(Date.now()), 1000)
        return () => window.clearInterval(timer)
    }, [open])

    return (
        <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger asChild>{props.children}</Popover.Trigger>
            <Popover.Portal>
                <Popover.Content
                    side="top"
                    align="start"
                    alignOffset={-8}
                    sideOffset={6}
                    collisionPadding={12}
                    className="z-50 w-[calc(100vw-1.5rem)] rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] p-1 shadow-lg sm:w-[26rem]"
                >
                    <div className="px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--app-hint)]">
                        {t('backgroundTasks.title')}
                    </div>
                    <div className="flex max-h-[min(50dvh,20rem)] flex-col overflow-y-auto">
                        {props.tasks.map((task, index) => {
                            const callId = task.agentCallId
                            const openAgent = props.onOpenAgent
                            return (
                                <TaskRow
                                    key={task.id || index}
                                    task={task}
                                    now={now}
                                    onStop={props.onStop}
                                    onOpen={openAgent && callId ? () => {
                                        setOpen(false)
                                        openAgent({ callId, title: task.command })
                                    } : undefined}
                                />
                            )
                        })}
                    </div>
                </Popover.Content>
            </Popover.Portal>
        </Popover.Root>
    )
}
