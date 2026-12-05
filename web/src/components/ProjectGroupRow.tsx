import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MutationObserver, useMutation, useQueryClient } from '@tanstack/react-query'
import { isLiveLifecycleState } from '@hapi/protocol'
import type { ApiClient } from '@/api/client'
import type { SessionSummary } from '@/types/api'
import { useTranslation } from '@/lib/use-translation'
import { useAddToast } from '@/lib/toast-context'
import { safeCopyToClipboard } from '@/lib/clipboard'
import { queryKeys } from '@/lib/query-keys'
import { usePlatform } from '@/hooks/usePlatform'
import { useLongPress } from '@/hooks/useLongPress'
import { useAnchoredMenu } from '@/hooks/useAnchoredMenu'
import { sessionArchiveMutationKey } from '@/hooks/mutations/useSessionActions'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ArchiveIcon, BellOffIcon, CopyIcon, InstructionsIcon, MoreHorizontalIcon, PlusIcon } from '@/components/icons'
import { MuteMenuItems } from '@/components/MuteMenuItems'
import { useNotificationMutes } from '@/hooks/useNotificationMutes'
import { FolderInstructionsDialog } from '@/components/FolderInstructionsDialog'

// Same liveness the hub archive route accepts.
export function isArchivable(session: SessionSummary): boolean {
    return session.active || isLiveLifecycleState(session.metadata?.lifecycleState)
}

/**
 * Sidebar project-group header row with a right-click / long-press menu.
 * `sessions` is the whole project group (not just the filtered rows), so
 * "Archive all" also reaches rows floated into the pinned sections.
 */
export function ProjectGroupRow(props: {
    className: string
    directory: string
    displayName: string
    sessions: SessionSummary[]
    api: ApiClient | null
    onClick?: () => void
    expanded?: boolean
    onNewSession?: () => void
    /** Folder sits in the sidebar archive (SOF-20): the menu offers to restore it. */
    archived?: boolean
    children: ReactNode
}) {
    const { directory, displayName, api, onClick, onNewSession } = props
    const { t } = useTranslation()
    const { haptic } = usePlatform()
    const addToast = useAddToast()
    const queryClient = useQueryClient()
    const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null)
    const [confirmOpen, setConfirmOpen] = useState(false)
    const [instructionsOpen, setInstructionsOpen] = useState(false)
    const mutes = useNotificationMutes(api)
    const folderMuted = mutes.isFolderMuted(directory)
    const liveSessions = props.sessions.filter(isArchivable)

    const closeMenu = () => setMenuPoint(null)
    const { menuRef, menuStyle } = useAnchoredMenu({
        isOpen: menuPoint !== null,
        onClose: closeMenu,
        anchorPoint: menuPoint ?? { x: 0, y: 0 },
        align: 'start'
    })
    // Touch long-press and right-click only; taps keep the row's native click.
    const { onTouchStart, onTouchMove, onTouchCancel, onContextMenu } = useLongPress({
        onLongPress: (point) => {
            haptic.impact('medium')
            setMenuPoint(point)
        }
    })

    const setFolderArchived = async (archived: boolean) => {
        if (!api) return
        const updated = await api.updateHubSettings({ archivedFolder: { path: directory, archived } })
        queryClient.setQueryData(queryKeys.hubSettings, updated)
    }
    const restoreFolder = useMutation({ mutationFn: () => setFolderArchived(false) })

    const archiveAll = useMutation({
        mutationFn: async () => {
            if (!api) return
            // Per-session archive key so row spinners and the delete dialog's
            // waiting-for-archive guard see each request.
            const results = await Promise.allSettled(liveSessions.map((s) => {
                const observer = new MutationObserver(queryClient, {
                    mutationKey: sessionArchiveMutationKey(s.id),
                    mutationFn: () => api.archiveSession(s.id)
                })
                // Detach once settled so the mutation can be garbage-collected.
                return observer.mutate().finally(() => observer.reset())
            }))
            void queryClient.invalidateQueries({ queryKey: queryKeys.sessions })
            const failed = results.filter((r) => r.status === 'rejected').length
            // The folder moves to the archive once nothing in it runs any more.
            if (failed === 0) await setFolderArchived(true)
            if (failed > 0) {
                addToast({
                    title: t('dialog.archive.error'),
                    body: t('dialog.archiveAll.failed', { n: failed, total: results.length }),
                    sessionId: '',
                    url: ''
                })
            }
        }
    })

    const run = (action: () => void) => () => {
        closeMenu()
        action()
    }
    const itemClassName = 'flex w-full items-center gap-3 rounded-md py-2 pl-3 pr-[42px] text-left text-base transition-colors hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]'
    const iconClassName = 'h-[18px] w-[18px] text-[var(--app-hint)]'

    return (
        <>
            <div
                className={props.className}
                style={{ WebkitTouchCallout: 'none' }}
                title={directory}
                role="button"
                tabIndex={0}
                aria-expanded={props.expanded}
                aria-haspopup="menu"
                onClick={onClick && (() => { if (!menuPoint) onClick() })}
                onKeyDown={(event) => {
                    // Ignore keys bubbling from the copy / new-session buttons.
                    if (event.target !== event.currentTarget) return
                    const menuKey = event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
                    if (!menuKey && event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    if (menuKey || !onClick) {
                        const rect = event.currentTarget.getBoundingClientRect()
                        setMenuPoint({ x: rect.left, y: rect.bottom })
                    } else {
                        onClick()
                    }
                }}
                onTouchStart={(event) => {
                    // Copy / new-session buttons keep plain taps; no long-press there.
                    if (!(event.target as Element).closest('button')) onTouchStart(event)
                }}
                onTouchMove={onTouchMove}
                onTouchCancel={onTouchCancel}
                onContextMenu={onContextMenu}
            >
                {props.children}
                {folderMuted ? (
                    <span title={t('mute.badge')} aria-label={t('mute.badge')} className="shrink-0 text-[var(--app-hint)]">
                        <BellOffIcon className="h-3.5 w-3.5" />
                    </span>
                ) : null}
                <button
                    type="button"
                    aria-label={t('sessions.group.menu')}
                    title={t('sessions.group.menu')}
                    aria-haspopup="menu"
                    onClick={(event) => {
                        event.stopPropagation()
                        const rect = event.currentTarget.getBoundingClientRect()
                        setMenuPoint({ x: rect.left, y: rect.bottom })
                    }}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                >
                    <MoreHorizontalIcon className="h-4 w-4" />
                </button>
            </div>

            {/* Portaled: the archive section's collapsible panel clips fixed children (SOF-25). */}
            {menuPoint ? createPortal(
                <div
                    ref={menuRef}
                    role="menu"
                    aria-label={displayName}
                    className="fixed z-50 box-border w-max max-w-[calc(100vw-16px)] rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] p-1 shadow-lg animate-menu-pop"
                    style={menuStyle}
                >
                    <button
                        type="button"
                        role="menuitem"
                        className={itemClassName}
                        onClick={run(() => {
                            safeCopyToClipboard(directory).then(
                                () => haptic.notification('success'),
                                () => haptic.notification('error')
                            )
                        })}
                    >
                        <CopyIcon className={iconClassName} />
                        {t('file.menu.copyPath')}
                    </button>
                    {onNewSession ? (
                        <button type="button" role="menuitem" className={itemClassName} onClick={run(onNewSession)}>
                            <PlusIcon className={iconClassName} />
                            {t('sessions.group.new')}
                        </button>
                    ) : null}
                    {api ? (
                        <button type="button" role="menuitem" className={itemClassName} onClick={run(() => setInstructionsOpen(true))}>
                            <InstructionsIcon className={iconClassName} />
                            {t('folderSettings.instructions.menu')}
                        </button>
                    ) : null}
                    {api ? (
                        <MuteMenuItems
                            muted={folderMuted}
                            itemClassName={itemClassName}
                            iconClassName={iconClassName}
                            onMute={(durationMs) => mutes.mute('folder', directory, durationMs)}
                            onUnmute={() => mutes.unmute('folder', directory)}
                            onDone={closeMenu}
                        />
                    ) : null}
                    {api && props.archived ? (
                        <button type="button" role="menuitem" className={itemClassName} onClick={run(() => restoreFolder.mutate())}>
                            <ArchiveIcon className={iconClassName} />
                            {t('sessions.group.restoreFolder')}
                        </button>
                    ) : api ? (
                        <button
                            type="button"
                            role="menuitem"
                            className={itemClassName}
                            onClick={run(() => liveSessions.length > 0 ? setConfirmOpen(true) : archiveAll.mutate())}
                        >
                            <ArchiveIcon className={iconClassName} />
                            {t('sessions.group.archiveFolder')}
                        </button>
                    ) : null}
                </div>,
                document.body
            ) : null}

            {instructionsOpen && api ? (
                <FolderInstructionsDialog
                    api={api}
                    directory={directory}
                    displayName={displayName}
                    onClose={() => setInstructionsOpen(false)}
                />
            ) : null}

            {confirmOpen ? (
                <ConfirmDialog
                    isOpen
                    onClose={() => setConfirmOpen(false)}
                    title={t('sessions.group.archiveFolder')}
                    description={t('dialog.archiveAll.description', { n: liveSessions.length, name: displayName })}
                    confirmLabel={t('dialog.archive.confirm')}
                    confirmingLabel={t('dialog.archive.confirming')}
                    onConfirm={archiveAll.mutateAsync}
                    isPending={archiveAll.isPending}
                    destructive
                />
            ) : null}
        </>
    )
}
