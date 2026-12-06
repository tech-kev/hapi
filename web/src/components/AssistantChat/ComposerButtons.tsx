import { createPortal } from 'react-dom'
import { ComposerPrimitive, useAui } from '@assistant-ui/react'
import { useAnchoredMenu, type AnchoredMenuPoint } from '@/hooks/useAnchoredMenu'
import { useLongPress } from '@/hooks/useLongPress'
import { useTranslation } from '@/lib/use-translation'
import { ScheduleIcon } from '@/components/icons'
import { AttachmentPicker } from './AttachmentPicker'
import { ScheduleTimePicker } from './ScheduleTimePicker'
import type { PendingSchedule, ScheduleTaskOptions } from './ScheduleTimePicker'
import { useFue } from '@/lib/use-fue'
import { FueCallout, FueDot } from '@/components/Fue'
import { Children, isValidElement, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode, type Ref } from 'react'
import { useComposerToolbarLayout, type ComposerToolbarItemId, type ComposerToolbarLayout } from '@/hooks/useComposerToolbarLayout'
import { useNarrowViewport } from '@/hooks/useNarrowViewport'
import type { ComposerSendIntent } from '@/lib/messageDelivery'
import { formatChatShortcut } from '@/lib/chatShortcuts'

function ToolbarItemSlot(props: { item: ComposerToolbarItemId; children: ReactNode }) {
    return <>{props.children}</>
}

function OrderedToolbarItems(props: { layout: ComposerToolbarLayout; children: ReactNode }) {
    const slots = Children.toArray(props.children).filter(
        (child): child is ReactElement<{ item: ComposerToolbarItemId; children: ReactNode }> => isValidElement(child),
    )
    const slotsByItem = new Map(slots.map((slot) => [slot.props.item, slot]))
    const renderItems = (items: ComposerToolbarItemId[]) => items.map((item) => {
        const slot = slotsByItem.get(item)
        if (!slot || slot.props.children == null) return null
        return <div key={item} className="shrink-0">{slot}</div>
    })

    if (props.layout.mode === 'split') {
        return <>{renderItems(props.layout.left)}<span className="flex-1" aria-hidden="true" />{renderItems(props.layout.right)}</>
    }
    return <>{renderItems([...props.layout.left, ...props.layout.right])}</>
}

export function getComposerToolbarJustifyContent(
    mode: ComposerToolbarLayout['mode'],
): 'safe center' | 'safe end' | 'flex-start' {
    return mode === 'center'
        ? 'safe center'
        : mode === 'right'
            ? 'safe end'
            : 'flex-start'
}

function ChevronIcon() {
    return <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M2.5 3.75L5 6.25L7.5 3.75" /></svg>
}

/**
 * Primary composer control fills the collapsed card height (Quest / touch).
 * Expanded editor: stay compact — fill-height would become a full-shell strip.
 */
export function isComposerPrimaryFillHeight(args: { expanded?: boolean }): boolean {
    return !args.expanded
}

export function unifiedButtonSizeClass(fillHeight: boolean): string {
    // Fill the composer card column: fixed width, stretch height, soft square.
    // Compact remains for isolated toolbar previews / legacy callers.
    return fillHeight
        ? 'h-full min-h-14 w-16 self-stretch rounded-none rounded-r-[20px]'
        : 'h-8 w-8 rounded-full'
}

function SettingsIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
    )
}

function SwitchToRemoteIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
            <line x1="12" y1="18" x2="12.01" y2="18" />
        </svg>
    )
}

function TerminalIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <rect x="3" y="4" width="18" height="16" rx="2" ry="2" />
            <polyline points="7 9 10 12 7 15" />
            <line x1="12" y1="15" x2="17" y2="15" />
        </svg>
    )
}

function AttachmentIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d="M21.44 11.05l-8.49 8.49a5.5 5.5 0 0 1-7.78-7.78l8.49-8.49a3.5 3.5 0 0 1 4.95 4.95l-8.49 8.49a1.5 1.5 0 0 1-2.12-2.12l7.78-7.78" />
        </svg>
    )
}

function ComposerExpandIcon(props: { expanded: boolean }) {
    return props.expanded ? (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d="M8 3v5H3" />
            <path d="m3 3 5 5" />
            <path d="M16 3v5h5" />
            <path d="m21 3-5 5" />
            <path d="M8 21v-5H3" />
            <path d="m3 21 5-5" />
            <path d="M16 21v-5h5" />
            <path d="m21 21-5-5" />
        </svg>
    ) : (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d="M8 3H3v5" />
            <path d="m3 3 5 5" />
            <path d="M16 3h5v5" />
            <path d="m21 3-5 5" />
            <path d="M8 21H3v-5" />
            <path d="m3 21 5-5" />
            <path d="M16 21h5v-5" />
            <path d="m21 21-5-5" />
        </svg>
    )
}

export function ComposerExpandButton(props: {
    expanded: boolean
    onToggle: () => void
}) {
    const { t } = useTranslation()
    const label = props.expanded ? t('composer.collapse') : t('composer.expand')

    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={props.expanded}
            className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                props.expanded
                    ? 'bg-[var(--app-bg)] text-[var(--app-link)]'
                    : 'text-[var(--app-fg)]/60 hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]'
            }`}
            onClick={props.onToggle}
        >
            <ComposerExpandIcon expanded={props.expanded} />
        </button>
    )
}

function AbortIcon(props: { spinning: boolean }) {
    if (props.spinning) {
        return (
            <svg
                className="animate-spin"
                xmlns="http://www.w3.org/2000/svg"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
            >
                <circle cx="12" cy="12" r="10" strokeOpacity="0.25" />
                <path d="M12 2a10 10 0 0 1 10 10" strokeOpacity="0.75" />
            </svg>
        )
    }

    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 16 16"
            fill="currentColor"
        >
            <path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm4-2.5a.5.5 0 0 1 .5-.5h4a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-.5.5h-4a.5.5 0 0 1-.5-.5v-4Z" />
        </svg>
    )
}

function SendIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <line x1="12" y1="19" x2="12" y2="5" />
            <polyline points="5 12 12 5 19 12" />
        </svg>
    )
}

function ScratchlistToggleIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <g transform="translate(0.5 -0.5)">
                <path d="M3.5 2.5h6L12.5 5.5v8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z" />
                <path d="M9.5 2.5v3h3M5 8.5h6M5 11h4" />
            </g>
        </svg>
    )
}

export function ComposerToolbarItemPreview(props: { item: ComposerToolbarItemId; label: string }) {
    const icon = (() => {
        switch (props.item) {
            case 'attachment': return <AttachmentIcon />
            case 'settings': return <SettingsIcon />
            case 'expand': return <ComposerExpandIcon expanded={false} />
            case 'terminal': return <TerminalIcon />
            case 'abort': return <AbortIcon spinning={false} />
            case 'switch': return <SwitchToRemoteIcon />
            case 'scratchlist': return <ScratchlistToggleIcon />
            case 'schedule': return <ScheduleIcon className="h-[18px] w-[18px]" />
            case 'fast': return <span className="text-xs font-medium">{props.label}</span>
            case 'model':
            case 'effort':
                return <><span className="max-w-24 truncate text-xs font-medium">{props.label}</span><ChevronIcon /></>
        }
    })()
    const isTextControl = props.item === 'model' || props.item === 'effort' || props.item === 'fast'
    return (
        <span
            className={`flex h-8 items-center justify-center rounded-full text-[var(--app-fg)]/60 ${isTextControl ? 'gap-1 px-3' : 'w-8'}`}
            aria-hidden="true"
        >
            {icon}
        </span>
    )
}

export function ComposerSendButtonPreview() {
    return <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black text-white dark:bg-white dark:text-black" aria-hidden="true"><SendIcon /></span>
}

/**
 * ScratchlistToggleButton — composer affordance for toggling scratchlist mode,
 * wrapped in the generic FUE (First-User Experience) primitive so a new
 * operator sees a pulsing dot + a one-time explainer popover the first time
 * they encounter the feature; once they engage with it, the dot disappears
 * for good and the entry counter takes over.
 *
 * The FUE wiring here is the canonical example for future features: the
 * pattern is "wrap the affordance in useFue + FueDot, conditionally render
 * FueCallout while engaging". See web/src/lib/use-fue.ts for the contract.
 */
function ScratchlistToggleButton(props: {
    scratchlistMode: boolean
    scratchlistCount: number
    shortcut?: string | null
    onScratchlistToggle: () => void
    controlsDisabled?: boolean
}) {
    const { t } = useTranslation()
    const fue = useFue('scratchlist-toggle')
    const buttonRef = useRef<HTMLButtonElement>(null)
    const shortcut = props.shortcut ? formatChatShortcut(props.shortcut) : null
    const tooltip = t('scratchlist.toggleTooltip')
    const fueBody = t('scratchlist.fueBody')

    const showFueDot = fue.status !== 'acknowledged'
    // Counter and FUE dot are mutually exclusive (see FueDot doc comment).
    // Onboarding signal beats inventory signal: the user can't read the
    // counter as "you have N items" until they understand the feature.
    const showCounter = !showFueDot && props.scratchlistCount > 0

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                aria-label={t('scratchlist.toggleAriaLabel')}
                title={shortcut ? t('composer.labelWithShortcut', { label: tooltip, shortcut }) : tooltip}
                aria-pressed={props.scratchlistMode ? true : false}
                disabled={props.controlsDisabled}
                onClick={() => {
                    fue.engage()
                    props.onScratchlistToggle()
                }}
                className={`relative flex h-8 w-8 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    props.scratchlistMode
                        ? 'bg-amber-500 text-white hover:bg-amber-600'
                        : 'text-[var(--app-fg)]/60 hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]'
                }`}
            >
                <ScratchlistToggleIcon />
                {showFueDot ? (
                    <FueDot
                        pulsing={fue.status === 'unseen'}
                        ariaLabel={t('fue.newFeatureDot')}
                    />
                ) : null}
                {showCounter ? (
                    <span
                        aria-hidden="true"
                        className="absolute -top-0.5 -right-0.5 min-w-[12px] h-3 px-[3px] flex items-center justify-center rounded-full bg-amber-500 text-white text-[8px] font-semibold leading-none tabular-nums shadow-sm"
                    >
                        {props.scratchlistCount > 99 ? '99+' : props.scratchlistCount}
                    </span>
                ) : null}
            </button>
            {fue.status === 'engaging' ? (
                <FueCallout
                    title={t('scratchlist.fueTitle')}
                    body={shortcut ? `${fueBody} ${t('scratchlist.fueShortcutHint', { shortcut })}` : fueBody}
                    onDismiss={fue.dismiss}
                    dismissLabel={t('fue.gotIt')}
                    closeAriaLabel={t('fue.closeAriaLabel')}
                    anchorRef={buttonRef}
                />
            ) : null}
        </>
    )
}

/**
 * TerminalButton — just-in-time FUE for terminal → agent (#2011).
 *
 * The terminal icon is the only composer entry into the session PTY, so it
 * carries the discovery tip for To agent / Selection to agent. First click
 * shows the explainer only: navigating away would unmount this button (and
 * the callout) before the operator could read it. Got it acknowledges and
 * then performs the navigation they originally wanted.
 */
function TerminalButton(props: {
    label: string
    onTerminal: () => void
    disabled: boolean
}) {
    const { t } = useTranslation()
    const fue = useFue('composer-terminal-to-agent')
    const buttonRef = useRef<HTMLButtonElement>(null)

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                aria-label={props.label}
                title={props.label}
                className="relative flex h-8 w-8 items-center justify-center rounded-full text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => {
                    if (fue.status !== 'acknowledged') {
                        fue.engage()
                        return
                    }
                    props.onTerminal()
                }}
                disabled={props.disabled}
            >
                <TerminalIcon />
                {fue.status !== 'acknowledged' ? (
                    <FueDot
                        pulsing={fue.status === 'unseen'}
                        ariaLabel={t('fue.newFeatureDot')}
                    />
                ) : null}
            </button>
            {fue.status === 'engaging' ? (
                <FueCallout
                    title={t('terminal.toAgent.fueTitle')}
                    body={t('terminal.toAgent.fueBody')}
                    onDismiss={() => {
                        fue.dismiss()
                        props.onTerminal()
                    }}
                    dismissLabel={t('fue.gotIt')}
                    closeAriaLabel={t('fue.closeAriaLabel')}
                    anchorRef={buttonRef}
                />
            ) : null}
        </>
    )
}

export function UnifiedButton(props: {
    canSend: boolean
    controlsDisabled: boolean
    onSend: (intent?: ComposerSendIntent) => void
    /**
     * Offer Steer / Queue for this one message on right-click, long-press or
     * the context-menu key. Callers set it while a turn is running.
     */
    sendMenu?: boolean
    /**
     * When true, stretch to the composer card height (beside input + toolbar).
     * Default true — Quest / touch need a full-height primary control.
     */
    fillHeight?: boolean
    /**
     * When true, the send button repaints amber and the aria-label
     * announces "Send to scratchlist" instead of "Send message". The
     * actual routing happens in SessionChat's wrapped onSend - the
     * button itself is content-agnostic.
     *
     * Caller MUST compute this from the actual routing decision (mode
     * AND no-pending-schedule). Attachments in scratchlist mode still
     * route to scratchlist. If the toggle is on but a pending schedule
     * would fall back to chat, the button must look like a normal chat send.
     */
    routesToScratchlist?: boolean
}) {
    const { t } = useTranslation()

    const hasText = props.canSend
    const routesToScratchlist = props.routesToScratchlist ?? false
    const fillHeight = props.fillHeight ?? true

    let className: string
    let ariaLabel: string
    if (routesToScratchlist) {
        // Amber send button - matches the scratchlist drawer accent.
        // Single visual signal carries the "this goes to the scratchlist"
        // contract; without it, the modal state is invisible to the user.
        className = 'bg-amber-500 text-white hover:bg-amber-600'
        ariaLabel = t('scratchlist.sendToScratchlist')
    } else if (hasText) {
        className = 'bg-black text-white'
        ariaLabel = t('composer.send')
    } else {
        className = 'bg-[#C0C0C0] text-white'
        ariaLabel = t('composer.send')
    }

    const isDisabled = props.controlsDisabled || !hasText
    const handleClick = useCallback(() => {
        if (hasText) props.onSend('default')
    }, [hasText, props.onSend])

    const menuEnabled = Boolean(props.sendMenu) && !routesToScratchlist && !isDisabled
    const buttonRef = useRef<HTMLButtonElement | null>(null)
    const [menuPoint, setMenuPoint] = useState<AnchoredMenuPoint | null>(null)
    const menuOpen = menuEnabled && menuPoint !== null
    const closeMenu = useCallback(() => setMenuPoint(null), [])
    // Forget the anchor once the menu stops applying (e.g. the turn ended),
    // or it would reopen by itself the next time a turn runs.
    useEffect(() => {
        if (!menuEnabled) setMenuPoint(null)
    }, [menuEnabled])
    const openMenu = useCallback(() => {
        const rect = buttonRef.current?.getBoundingClientRect()
        if (rect) setMenuPoint({ x: rect.left + rect.width / 2, y: rect.top })
    }, [])
    const { menuRef, menuStyle } = useAnchoredMenu({
        isOpen: menuOpen,
        onClose: closeMenu,
        anchorPoint: menuPoint ?? NO_MENU_POINT,
    })
    const longPress = useLongPress({
        interaction: 'touch-only-native-click',
        longPressEnabled: menuEnabled,
        disabled: isDisabled,
        onLongPress: openMenu,
        onClick: handleClick,
    })

    const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.key === 'Escape') {
            buttonRef.current?.focus()
            return
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        if (items.length === 0) return
        event.preventDefault()
        const current = items.indexOf(document.activeElement as HTMLElement)
        const step = event.key === 'ArrowDown' ? 1 : -1
        const next = current < 0 ? 0 : (current + step + items.length) % items.length
        items[next]?.focus()
    }

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                onClick={longPress.onClick}
                onTouchStart={longPress.onTouchStart}
                onTouchMove={longPress.onTouchMove}
                onTouchEnd={longPress.onTouchEnd}
                onTouchCancel={longPress.onTouchCancel}
                onContextMenu={menuEnabled ? (event) => {
                    event.preventDefault()
                    openMenu()
                } : undefined}
                onKeyDown={menuEnabled ? (event) => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                        event.preventDefault()
                        openMenu()
                    }
                } : undefined}
                aria-haspopup={menuEnabled ? 'menu' : undefined}
                aria-expanded={menuEnabled ? menuOpen : undefined}
                style={menuEnabled ? { WebkitTouchCallout: 'none' } : undefined}
                disabled={isDisabled}
                aria-label={ariaLabel}
                title={ariaLabel}
                data-testid="composer-unified-button"
                data-size={fillHeight ? 'fill' : 'compact'}
                className={`flex ${unifiedButtonSizeClass(fillHeight)} items-center justify-center transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
            >
                <SendIcon />
            </button>
            {menuOpen ? createPortal(
                <div
                    ref={menuRef}
                    role="menu"
                    aria-label={t('composer.sendOptions')}
                    className="fixed z-[61] box-border w-max max-w-[calc(100vw-16px)] rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] p-1 shadow-lg animate-menu-pop"
                    style={menuStyle}
                    onKeyDown={handleMenuKeyDown}
                >
                    {(['steer', 'queue'] as const).map((intent) => (
                        <button
                            key={intent}
                            type="button"
                            role="menuitem"
                            className="flex min-h-11 w-full items-center rounded-md px-3 text-left text-sm hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                            onClick={() => {
                                closeMenu()
                                props.onSend(intent)
                            }}
                        >
                            {t(intent === 'steer' ? 'composer.sendMenu.steer' : 'composer.sendMenu.queue')}
                        </button>
                    ))}
                </div>,
                document.body,
            ) : null}
        </>
    )
}

const NO_MENU_POINT: AnchoredMenuPoint = { x: 0, y: 0 }

/**
 * Start every selected file immediately so inactive-session attachment handoff
 * can coalesce one multi-file selection into a single transfer.
 */
export async function addSelectedAttachments(
    addAttachment: (file: File) => Promise<void>,
    files: readonly File[],
): Promise<void> {
    await Promise.all(files.map(async (file) => {
        try {
            await addAttachment(file)
        } catch (error) {
            console.error('Error adding selected attachment:', error)
        }
    }))
}

export function ComposerButtons(props: {
    canSend: boolean
    /** Offer Steer / Queue on the send button (a turn is running). */
    sendMenu?: boolean
    controlsDisabled: boolean
    showSettingsButton: boolean
    settingsButtonRef?: Ref<HTMLButtonElement>
    settingsDisabled?: boolean
    onSettingsToggle: () => void
    expanded: boolean
    onExpandedToggle: () => void
    showTerminalButton: boolean
    terminalDisabled: boolean
    terminalLabel: string
    onTerminal: () => void
    showAbortButton: boolean
    abortDisabled: boolean
    isAborting: boolean
    onAbort: () => void
    showSwitchButton: boolean
    switchDisabled: boolean
    isSwitching: boolean
    onSwitch: () => void
    onSend: (intent?: ComposerSendIntent) => void
    /** When the 5h session limit resets, for the schedule picker (SOF-35). */
    limitResetAt?: number | null
    pendingSchedule?: PendingSchedule | null
    onSchedule?: (pending: PendingSchedule) => void
    onClearSchedule?: () => void
    /** Repeat / queue tasks in the clock panel (SOF-65). */
    scheduleTasks?: ScheduleTaskOptions
    // The backend rejects scheduled-send + attachment combinations (the per-CLI
    // upload directory is torn down before a mature emit could read the files).
    // The composer must surface that constraint at UI time so the user never
    // builds a submission the hub will reject — see hub/web/routes/messages.ts.
    hasAttachments?: boolean
    // SessionChat omits the attachment adapter when an inactive session cannot
    // resume. Keep the custom mobile picker disabled in that state instead of
    // accepting a file that assistant-ui cannot attach.
    attachmentsEnabled?: boolean
    // Generic model/effort value buttons
    modelValueLabel?: string
    modelValueButtonRef?: Ref<HTMLButtonElement>
    modelValueDisabled?: boolean
    modelValueOpen?: boolean
    onModelValueToggle?: () => void
    fastModeEnabled?: boolean
    onFastModeToggle?: () => void
    effortValueLabel?: string
    effortValueButtonRef?: Ref<HTMLButtonElement>
    effortValueDisabled?: boolean
    effortValueOpen?: boolean
    onEffortValueToggle?: () => void
    // Scratchlist drawer toggle. When `onScratchlistToggle` is provided, a
    // notepad icon appears next to the schedule-send icon. Click toggles
    // composer-send-routing between chat and scratchlist; SessionChat owns
    // the actual routing decision via its wrapped onSend.
    scratchlistMode?: boolean
    scratchlistCount?: number
    scratchlistShortcut?: string | null
    onScratchlistToggle?: () => void
    /**
     * When true, omit UnifiedButton — HappyComposer places it in a
     * full-height column beside the input + toolbar.
     */
    omitPrimaryButton?: boolean
}) {
    const { t } = useTranslation()
    const { layout } = useComposerToolbarLayout()
    const isNarrowViewport = useNarrowViewport()
    // Narrow viewports collapse the model/effort value buttons into the settings
    // sheet, so the gear must stay reachable even when a persisted layout hides
    // it (otherwise no session-settings trigger remains). Wide layouts keep
    // honoring the user's hidden choice.
    const effectiveLayout: ComposerToolbarLayout = isNarrowViewport && layout.hidden.includes('settings')
        ? {
            ...layout,
            hidden: layout.hidden.filter((item) => item !== 'settings'),
            left: [...layout.left, 'settings'],
        }
        : layout
    const [showSchedulePicker, setShowSchedulePicker] = useState(false)
    const scheduleButtonRef = useRef<HTMLButtonElement>(null)

    const hasSchedule = props.pendingSchedule != null
    const hasAttachments = props.hasAttachments ?? false
    const attachmentsEnabled = props.attachmentsEnabled ?? true
    const toolbarJustifyContent = getComposerToolbarJustifyContent(layout.mode)
    const api = useAui()
    const handleAttachmentFiles = useCallback(async (files: readonly File[]) => {
        const composer = api.composer()
        await addSelectedAttachments((file) => composer.addAttachment(file), files)
    }, [api])

    return (
        <div className="flex shrink-0 items-center gap-1 px-2 pb-2">
            <div
                data-testid="composer-toolbar-items"
                className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                style={{ justifyContent: toolbarJustifyContent }}
            >
                <OrderedToolbarItems layout={effectiveLayout}>
                <ToolbarItemSlot item="attachment">
                {isNarrowViewport ? (
                    <AttachmentPicker
                        disabled={props.controlsDisabled || hasSchedule || !attachmentsEnabled}
                        onFilesSelected={handleAttachmentFiles}
                    />
                ) : (
                    <ComposerPrimitive.AddAttachment
                        aria-label={t('composer.attach')}
                        title={t('composer.attach')}
                        disabled={props.controlsDisabled || hasSchedule}
                        className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        <AttachmentIcon />
                    </ComposerPrimitive.AddAttachment>
                )}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="settings">
                {props.showSettingsButton ? (
                    <button
                        ref={props.settingsButtonRef}
                        type="button"
                        aria-label={t('composer.settings')}
                        title={t('composer.settings')}
                        className="settings-button flex h-8 w-8 items-center justify-center rounded-full text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]"
                        onClick={props.onSettingsToggle}
                        disabled={props.settingsDisabled ?? props.controlsDisabled}
                    >
                        <SettingsIcon />
                    </button>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="expand">
                <ComposerExpandButton
                    expanded={props.expanded}
                    onToggle={props.onExpandedToggle}
                />
                </ToolbarItemSlot>

                <ToolbarItemSlot item="fast">
                {props.onFastModeToggle ? (
                    <button
                        type="button"
                        aria-label={t('misc.fastMode')}
                        aria-pressed={props.fastModeEnabled}
                        title={t('misc.fastMode')}
                        disabled={props.controlsDisabled}
                        onClick={props.onFastModeToggle}
                        className={`flex h-8 items-center rounded-full px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                            props.fastModeEnabled
                                ? 'bg-[var(--app-button)] text-[var(--app-button-text)]'
                                : 'text-[var(--app-fg)]/60 hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]'
                        }`}
                    >
                        {t('misc.fastModeFast')}
                    </button>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="model">
                {props.modelValueLabel ? (
                    <button
                        ref={props.modelValueButtonRef}
                        type="button"
                        aria-label={props.modelValueLabel}
                        title={props.modelValueLabel}
                        className={`flex h-8 items-center gap-1 rounded-full px-3 text-xs font-medium transition-colors ${
                            props.modelValueOpen
                                ? 'bg-[var(--app-secondary-bg)] text-[var(--app-link)]'
                                : 'text-[var(--app-fg)]/60 hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]'
                        }`}
                        onClick={props.onModelValueToggle}
                        disabled={props.modelValueDisabled}
                    >
                        {props.modelValueLabel}
                        <ChevronIcon />
                    </button>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="effort">
                {props.effortValueLabel ? (
                    <button
                        ref={props.effortValueButtonRef}
                        type="button"
                        aria-label={props.effortValueLabel}
                        title={props.effortValueLabel}
                        className={`flex h-8 items-center gap-1 rounded-full px-3 text-xs font-medium transition-colors ${
                            props.effortValueOpen
                                ? 'bg-[var(--app-secondary-bg)] text-[var(--app-link)]'
                                : 'text-[var(--app-fg)]/60 hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]'
                        }`}
                        onClick={props.onEffortValueToggle}
                        disabled={props.effortValueDisabled}
                    >
                        {props.effortValueLabel}
                        <ChevronIcon />
                    </button>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="terminal">
                {props.showTerminalButton ? (
                    <TerminalButton
                        label={props.terminalLabel}
                        onTerminal={props.onTerminal}
                        disabled={props.terminalDisabled}
                    />
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="abort">
                {props.showAbortButton ? (
                    <button
                        type="button"
                        aria-label={t('composer.abort')}
                        title={t('composer.abort')}
                        disabled={props.abortDisabled}
                        className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-50"
                        onClick={props.onAbort}
                    >
                        <AbortIcon spinning={props.isAborting} />
                    </button>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="switch">
                {props.showSwitchButton ? (
                    <button
                        type="button"
                        aria-label={t('composer.switchRemote')}
                        title={t('composer.switchRemote')}
                        disabled={props.switchDisabled}
                        className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                        onClick={props.onSwitch}
                    >
                        <SwitchToRemoteIcon />
                    </button>
                ) : null}
                </ToolbarItemSlot>


                {/*
                 * Scratchlist toggle - prototype of the composer-controlled
                 * drawer (replaces the always-visible orange band). Counter
                 * shown only when entries exist (>0); empty-state shows just
                 * the icon to avoid the "you have 0 things" guilt UI.
                 *
                 * Clicking enters scratchlist mode: the send button repaints
                 * amber and SessionChat's wrapped onSend routes the next
                 * submission to addScratchlistEntry() instead of the chat.
                 * Mode is sticky - operator clicks the icon again to exit.
                 */}
                <ToolbarItemSlot item="scratchlist">
                {props.onScratchlistToggle ? (
                    <div>
                        <ScratchlistToggleButton
                            scratchlistMode={props.scratchlistMode ?? false}
                            scratchlistCount={props.scratchlistCount ?? 0}
                            shortcut={props.scratchlistShortcut}
                            onScratchlistToggle={props.onScratchlistToggle}
                            controlsDisabled={props.controlsDisabled}
                        />
                    </div>
                ) : null}
                </ToolbarItemSlot>

                {/* Schedule button — only shown when onSchedule handler is provided */}
                <ToolbarItemSlot item="schedule">
                {props.onSchedule ? (
                    <div>
                        <button
                            ref={scheduleButtonRef}
                            type="button"
                            aria-label={t('composer.scheduleSend')}
                            title={t('composer.scheduleSend')}
                            disabled={props.controlsDisabled || hasAttachments}
                            onClick={() => {
                                if (hasSchedule && props.onClearSchedule) {
                                    props.onClearSchedule()
                                } else {
                                    setShowSchedulePicker((v) => !v)
                                }
                            }}
                            className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                                hasSchedule
                                    ? 'bg-blue-500 text-white hover:bg-blue-600'
                                    : 'text-[var(--app-fg)]/60 hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]'
                            }`}
                        >
                            <ScheduleIcon className="h-[18px] w-[18px]" />
                        </button>
                        {showSchedulePicker && (
                            <ScheduleTimePicker
                                anchorRef={scheduleButtonRef}
                                onSchedule={(pending) => {
                                    props.onSchedule!(pending)
                                    setShowSchedulePicker(false)
                                }}
                                onClose={() => setShowSchedulePicker(false)}
                                pendingSchedule={props.pendingSchedule}
                                limitResetAt={props.limitResetAt}
                                tasks={props.scheduleTasks}
                            />
                        )}
                    </div>
                ) : null}
                </ToolbarItemSlot>
                </OrderedToolbarItems>
            </div>

            {props.omitPrimaryButton ? null : (
                <UnifiedButton
                    canSend={props.canSend}
                    controlsDisabled={props.controlsDisabled}
                    onSend={props.onSend}
                    sendMenu={props.sendMenu}
                    fillHeight={false}
                    /*
                     * Derived, NOT raw scratchlistMode. Mirror SessionChat's
                     * shouldRouteToScratchlist: amber + "Send to scratchlist"
                     * whenever mode is on and there is no pending schedule.
                     * Attachments route to scratchlist too (hub upload adapter).
                     */
                    routesToScratchlist={
                        (props.scratchlistMode ?? false)
                        && props.pendingSchedule == null
                    }
                />
            )}
        </div>
    )
}
