import {
    AssistantRuntimeProvider,
    type ChatModelAdapter,
    useLocalRuntime,
} from '@assistant-ui/react'
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import {
    ComposerButtons,
    ComposerExpandButton,
    addSelectedAttachments,
    getComposerToolbarJustifyContent,
    isComposerPrimaryFillHeight,
    UnifiedButton,
} from './ComposerButtons'

const adapter: ChatModelAdapter = {
    async *run() {},
}

function RuntimeProviders(props: { children: ReactNode }) {
    const runtime = useLocalRuntime(adapter)
    return (
        <AssistantRuntimeProvider runtime={runtime}>
            <I18nProvider>{props.children}</I18nProvider>
        </AssistantRuntimeProvider>
    )
}

function renderInProviders(ui: ReactElement) {
    return render(<I18nProvider>{ui}</I18nProvider>)
}

/**
 * Regression tests for upstream review on PR #798
 * (github-actions[bot] [Major]: "Send button advertises scratchlist
 * routing even when the submit will go to chat").
 *
 * UnifiedButton's visible state (amber + "Send to scratchlist" label
 * vs. black + "Send message" label) MUST reflect the actual routing
 * decision rather than the raw scratchlist toggle. Callers are
 * responsible for computing routesToScratchlist from
 * (mode, attachments, schedule); these tests pin the contract that
 * routesToScratchlist=false drives the chat-style render.
 */

function getButton(label: RegExp | string): HTMLButtonElement {
    return screen.getByRole('button', { name: label }) as HTMLButtonElement
}

function stubViewport(matches: boolean) {
    const mediaQueryList = {
        matches,
        media: '(max-width: 640px)',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
    } as unknown as MediaQueryList
    vi.spyOn(window, 'matchMedia').mockReturnValue(mediaQueryList)
}

function composerToolbar(overrides: Partial<ComponentProps<typeof ComposerButtons>> = {}) {
    const noop = () => {}
    return (
        <RuntimeProviders>
            <ComposerButtons
                canSend={false}
                controlsDisabled={false}
                showSettingsButton={false}
                onSettingsToggle={noop}
                expanded={false}
                onExpandedToggle={noop}
                showTerminalButton={false}
                terminalDisabled={false}
                terminalLabel="Terminal"
                onTerminal={noop}
                showAbortButton={false}
                abortDisabled={false}
                isAborting={false}
                onAbort={noop}
                showSwitchButton={false}
                switchDisabled={false}
                isSwitching={false}
                onSwitch={noop}
                onSend={noop}
                {...overrides}
            />
        </RuntimeProviders>
    )
}

describe('UnifiedButton — routesToScratchlist visual state', () => {
    const noop = () => {}

    afterEach(() => {
        cleanup()
    })

    it('paints amber + announces "Send to scratchlist" when routesToScratchlist=true', () => {
        renderInProviders(
            <UnifiedButton
                canSend
                controlsDisabled={false}
                onSend={noop}
                routesToScratchlist
            />,
        )
        const btn = getButton(/scratchlist/i)
        expect(btn.className).toContain('bg-amber-500')
    })

    it('paints chat black + announces "Send" when routesToScratchlist=false (e.g. pending schedule)', () => {
        // Caller computed routesToScratchlist=false because a pending schedule
        // forces chat fallback. The button must look like a normal chat send.
        renderInProviders(
            <UnifiedButton
                canSend
                controlsDisabled={false}
                onSend={noop}
                routesToScratchlist={false}
            />,
        )
        const btn = getButton('Send')
        expect(btn.className).not.toContain('bg-amber-500')
        expect(btn.className).toContain('bg-black')
    })

    it('defaults routesToScratchlist to false when omitted', () => {
        renderInProviders(
            <UnifiedButton
                canSend
                controlsDisabled={false}
                onSend={noop}
            />,
        )
        const btn = getButton('Send')
        expect(btn.className).not.toContain('bg-amber-500')
    })
})

describe('UnifiedButton — default send intent', () => {
    afterEach(() => {
        cleanup()
        vi.useRealTimers()
    })

    function renderSendButton(overrides: Partial<ComponentProps<typeof UnifiedButton>> = {}) {
        const onSend = vi.fn()
        renderInProviders(
            <UnifiedButton
                canSend
                controlsDisabled={false}
                onSend={onSend}
                {...overrides}
            />,
        )
        const label = overrides.routesToScratchlist ? /scratchlist/i : 'Send'
        return { onSend, button: getButton(label) }
    }

    it('keeps normal native click and keyboard activation as the default send intent', () => {
        const { onSend, button } = renderSendButton()

        fireEvent.keyDown(button, { key: 'Enter' })
        expect(onSend).not.toHaveBeenCalled()
        fireEvent.click(button, { detail: 1 })

        expect(onSend).toHaveBeenCalledOnce()
        expect(onSend).toHaveBeenCalledWith('default')
    })

    it('keeps touch tap, desktop mouse hold, and desktop right-click on normal behavior', () => {
        vi.useFakeTimers()
        const { onSend, button } = renderSendButton()

        fireEvent.touchStart(button, { touches: [{ clientX: 10, clientY: 10 }] })
        fireEvent.touchEnd(button, { changedTouches: [{ clientX: 10, clientY: 10 }] })
        fireEvent.click(button)

        fireEvent.mouseDown(button, { button: 0, clientX: 10, clientY: 10 })
        act(() => vi.advanceTimersByTime(500))
        fireEvent.mouseUp(button, { button: 0, clientX: 10, clientY: 10 })
        fireEvent.click(button)
        const contextMenuWasNotPrevented = fireEvent.contextMenu(button, { clientX: 10, clientY: 10 })

        expect(onSend).toHaveBeenCalledTimes(2)
        expect(onSend).toHaveBeenNthCalledWith(1, 'default')
        expect(onSend).toHaveBeenNthCalledWith(2, 'default')
        expect(contextMenuWasNotPrevented).toBe(true)
    })
})

describe('UnifiedButton — Steer / Queue send menu', () => {
    afterEach(() => {
        cleanup()
        vi.useRealTimers()
    })

    function renderSendButton(overrides: Partial<ComponentProps<typeof UnifiedButton>> = {}) {
        const onSend = vi.fn()
        renderInProviders(
            <UnifiedButton
                canSend
                controlsDisabled={false}
                onSend={onSend}
                sendMenu
                {...overrides}
            />,
        )
        return { onSend, button: getButton('Send') }
    }

    it.each([
        ['steer', 'Steer into current turn'],
        ['queue', 'Queue until turn ends'],
    ] as const)('sends with an explicit %s from the right-click menu', (intent, label) => {
        const { onSend, button } = renderSendButton()

        expect(fireEvent.contextMenu(button)).toBe(false)
        expect(button.getAttribute('aria-expanded')).toBe('true')
        fireEvent.click(screen.getByRole('menuitem', { name: label }))

        expect(onSend).toHaveBeenCalledExactlyOnceWith(intent)
        expect(screen.queryByRole('menu')).toBeNull()
    })

    it('keeps a plain click on the default intent while the menu is available', () => {
        const { onSend, button } = renderSendButton()

        fireEvent.click(button, { detail: 1 })

        expect(onSend).toHaveBeenCalledExactlyOnceWith('default')
        expect(screen.queryByRole('menu')).toBeNull()
    })

    it('opens the menu from the keyboard and moves between items with the arrow keys', () => {
        const { button } = renderSendButton()

        fireEvent.keyDown(button, { key: 'F10', shiftKey: true })
        const menu = screen.getByRole('menu', { name: 'Send options' })
        const [steer, queue] = screen.getAllByRole('menuitem')
        steer!.focus()

        fireEvent.keyDown(menu, { key: 'ArrowDown' })
        expect(document.activeElement).toBe(queue)
        fireEvent.keyDown(menu, { key: 'ArrowDown' })
        expect(document.activeElement).toBe(steer)
        fireEvent.keyDown(menu, { key: 'ArrowUp' })
        expect(document.activeElement).toBe(queue)
    })

    it('closes an open menu when the turn ends and does not reopen it on the next turn', () => {
        const onSend = vi.fn()
        const props = { canSend: true, controlsDisabled: false, onSend }
        const { rerender } = renderInProviders(<UnifiedButton {...props} sendMenu />)

        fireEvent.contextMenu(getButton('Send'))
        expect(screen.getByRole('menu')).toBeInTheDocument()

        rerender(<I18nProvider><UnifiedButton {...props} sendMenu={false} /></I18nProvider>)
        expect(screen.queryByRole('menu')).toBeNull()
        rerender(<I18nProvider><UnifiedButton {...props} sendMenu /></I18nProvider>)
        expect(screen.queryByRole('menu')).toBeNull()
        expect(onSend).not.toHaveBeenCalled()
    })

    it('opens the same menu on a touch long-press without sending', () => {
        vi.useFakeTimers()
        const { onSend, button } = renderSendButton()

        fireEvent.touchStart(button, { touches: [{ clientX: 10, clientY: 10 }] })
        act(() => vi.advanceTimersByTime(500))
        fireEvent.touchEnd(button, { changedTouches: [{ clientX: 10, clientY: 10 }] })
        fireEvent.click(button, { detail: 1 })

        expect(screen.getByRole('menu')).toBeInTheDocument()
        expect(onSend).not.toHaveBeenCalled()
    })

    it('offers no menu without text or when sending to the scratchlist', () => {
        const empty = renderSendButton({ canSend: false })
        expect(fireEvent.contextMenu(empty.button)).toBe(true)
        expect(screen.queryByRole('menu')).toBeNull()
        cleanup()

        const onSend = vi.fn()
        renderInProviders(
            <UnifiedButton canSend controlsDisabled={false} onSend={onSend} sendMenu routesToScratchlist />,
        )
        expect(fireEvent.contextMenu(getButton(/scratchlist/i))).toBe(true)
        expect(screen.queryByRole('menu')).toBeNull()
    })
})

describe('ComposerExpandButton', () => {
    afterEach(() => {
        cleanup()
    })

    it('announces and triggers expansion', () => {
        const onToggle = vi.fn()
        renderInProviders(<ComposerExpandButton expanded={false} onToggle={onToggle} />)

        const button = getButton('Expand message editor')
        expect(button.getAttribute('aria-pressed')).toBe('false')
        fireEvent.click(button)
        expect(onToggle).toHaveBeenCalledOnce()
    })

    it('announces the collapse action while expanded', () => {
        renderInProviders(<ComposerExpandButton expanded onToggle={() => {}} />)

        const button = getButton('Collapse message editor')
        expect(button.getAttribute('aria-pressed')).toBe('true')
        expect(button.className).toContain('text-[var(--app-link)]')
    })
})

describe('ComposerButtons responsive toolbar', () => {
    afterEach(cleanup)

    it('keeps toolbar actions non-shrinking inside a horizontal scroll area', () => {
        const noop = () => {}
        render(
            <RuntimeProviders>
                <div style={{ width: 320 }}>
                    <ComposerButtons
                        canSend
                        controlsDisabled={false}
                        showSettingsButton
                        onSettingsToggle={noop}
                        expanded={false}
                        onExpandedToggle={noop}
                        showTerminalButton
                        terminalDisabled={false}
                        terminalLabel="Terminal"
                        onTerminal={noop}
                        showAbortButton
                        abortDisabled={false}
                        isAborting={false}
                        onAbort={noop}
                        showSwitchButton
                        switchDisabled={false}
                        isSwitching={false}
                        onSwitch={noop}
                        onSend={noop}
                        onSchedule={noop}
                        onScratchlistToggle={noop}
                    />
                </div>
            </RuntimeProviders>,
        )

        const toolbar = screen.getByTestId('composer-toolbar-items')
        expect(toolbar.className).toContain('overflow-x-auto')
        const toolbarButtons = within(toolbar).getAllByRole('button')
        expect(toolbarButtons.length).toBeGreaterThanOrEqual(8)
        for (const button of toolbarButtons) {
            expect(button.closest('.shrink-0')).not.toBeNull()
        }
    })

    it('uses overflow-safe alignment for centered and right-aligned layouts', () => {
        expect(getComposerToolbarJustifyContent('center')).toBe('safe center')
        expect(getComposerToolbarJustifyContent('right')).toBe('safe end')
        expect(getComposerToolbarJustifyContent('left')).toBe('flex-start')
        expect(getComposerToolbarJustifyContent('split')).toBe('flex-start')
    })
})

describe('ComposerButtons shortcut hints', () => {
    afterEach(cleanup)

    it('updates the scratchlist tooltip and first-use callout as its shortcut changes', () => {
        const onScratchlistToggle = vi.fn()
        const renderToolbar = (scratchlistShortcut: string | null) => composerToolbar({
            scratchlistShortcut,
            onScratchlistToggle,
        })
        const view = render(renderToolbar('mod+shift+s'))
        const button = getButton('Scratchlist drawer')
        expect(button.title).toContain('Ctrl/Cmd + Shift + S')
        fireEvent.click(button)
        const callout = screen.getByRole('dialog')
        expect(callout).toHaveTextContent('Ctrl/Cmd + Shift + S')

        view.rerender(renderToolbar('shift+ArrowUp'))
        expect(button.title).toContain('Shift + ↑')
        expect(callout).toHaveTextContent('press Shift + ↑ in the chat input')

        view.rerender(renderToolbar(null))
        expect(button.title).toBe('Scratchlist — park notes & drafts')
        expect(callout).toHaveTextContent('Click the icon again to leave.')
        expect(callout).not.toHaveTextContent(/Shift|Ctrl\/Cmd/)

        view.rerender(renderToolbar('mod+shift+s'))
        expect(button.title).toContain('Ctrl/Cmd + Shift + S')
        expect(callout).toHaveTextContent('Ctrl/Cmd + Shift + S')
    })

})

describe('ComposerButtons attachment entrypoint', () => {
    afterEach(() => {
        cleanup()
        vi.restoreAllMocks()
    })

    it('keeps the original assistant-ui attachment trigger on wide viewports', () => {
        stubViewport(false)
        render(composerToolbar())

        expect(getButton('Attach file')).toBeInTheDocument()
        expect(screen.queryByTestId('composer-attachment-picker-trigger')).not.toBeInTheDocument()
        expect(screen.queryByTestId('composer-attachment-picker')).not.toBeInTheDocument()
    })

    it('uses the HAPI source panel on narrow viewports', () => {
        stubViewport(true)
        render(composerToolbar())

        expect(screen.getByTestId('composer-attachment-picker-trigger')).toBeInTheDocument()
        expect(screen.queryByRole('dialog', { name: 'Add attachment' })).not.toBeInTheDocument()

        fireEvent.click(screen.getByTestId('composer-attachment-picker-trigger'))

        expect(screen.getByRole('dialog', { name: 'Add attachment' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Photos' })).toBeInTheDocument()
    })

    it('disables the mobile entry when the session has no attachment adapter', () => {
        stubViewport(true)
        render(composerToolbar({ attachmentsEnabled: false }))

        expect(screen.getByTestId('composer-attachment-picker-trigger')).toBeDisabled()
    })

    it('starts all selected attachments before the first handoff resolves', async () => {
        const first = new File(['first'], 'first.txt', { type: 'text/plain' })
        const second = new File(['second'], 'second.txt', { type: 'text/plain' })
        const started: string[] = []
        let resolveFirst!: () => void
        const firstPending = new Promise<void>((resolve) => {
            resolveFirst = resolve
        })
        const addAttachment = vi.fn((file: File) => {
            started.push(file.name)
            return file === first ? firstPending : Promise.resolve()
        })

        const pending = addSelectedAttachments(addAttachment, [first, second])

        expect(started).toEqual(['first.txt', 'second.txt'])
        resolveFirst()
        await pending
        expect(addAttachment).toHaveBeenCalledTimes(2)
    })
})

describe('ComposerButtons terminal To agent FUE', () => {
    afterEach(() => {
        cleanup()
        window.localStorage.removeItem('hapi.fue.v1.composer-terminal-to-agent')
    })

    function renderTerminalToolbar(onTerminal: () => void) {
        const noop = () => {}
        return render(
            <RuntimeProviders>
                <ComposerButtons
                    canSend
                    controlsDisabled={false}
                    showSettingsButton={false}
                    onSettingsToggle={noop}
                    expanded={false}
                    onExpandedToggle={noop}
                    showTerminalButton
                    terminalDisabled={false}
                    terminalLabel="Terminal"
                    onTerminal={onTerminal}
                    showAbortButton={false}
                    abortDisabled
                    isAborting={false}
                    onAbort={noop}
                    showSwitchButton={false}
                    switchDisabled
                    isSwitching={false}
                    onSwitch={noop}
                    onSend={noop}
                />
            </RuntimeProviders>,
        )
    }

    it('shows a pulsing FUE dot until acknowledged', () => {
        renderTerminalToolbar(() => {})
        const terminal = screen.getByRole('button', { name: 'Terminal' })
        expect(within(terminal).getByRole('status', { name: 'New feature available' })).toBeInTheDocument()
    })

    it('opens the To agent explainer on first click without navigating', () => {
        const onTerminal = vi.fn()
        renderTerminalToolbar(onTerminal)

        fireEvent.click(screen.getByRole('button', { name: 'Terminal' }))

        expect(onTerminal).not.toHaveBeenCalled()
        expect(screen.getByRole('dialog', { name: 'Send terminal to agent' })).toBeInTheDocument()
        expect(screen.getByText(/Selection to agent/i)).toBeInTheDocument()
    })

    it('navigates after Got it and persists acknowledgement', () => {
        const onTerminal = vi.fn()
        renderTerminalToolbar(onTerminal)

        fireEvent.click(screen.getByRole('button', { name: 'Terminal' }))
        fireEvent.click(screen.getByRole('button', { name: 'Got it' }))

        expect(onTerminal).toHaveBeenCalledOnce()
        expect(window.localStorage.getItem('hapi.fue.v1.composer-terminal-to-agent')).toBe('1')
        expect(screen.queryByRole('dialog', { name: 'Send terminal to agent' })).not.toBeInTheDocument()
    })
})

describe('isComposerPrimaryFillHeight', () => {
    it('fills the collapsed card and stays compact while the editor is expanded', () => {
        expect(isComposerPrimaryFillHeight({ expanded: false })).toBe(true)
        expect(isComposerPrimaryFillHeight({ expanded: true })).toBe(false)
    })
})
