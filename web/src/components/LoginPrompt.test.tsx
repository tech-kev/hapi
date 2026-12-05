import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { I18nProvider } from '@/lib/i18n-context'
import { AUTH_PROXY_REDIRECT_MESSAGE } from '@/api/authProxy'
import { LoginPrompt } from './LoginPrompt'

function renderWithProviders(ui: React.ReactElement) {
    return render(
        <I18nProvider>
            {ui}
        </I18nProvider>
    )
}

describe('LoginPrompt', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        const localStorageMock = {
            getItem: vi.fn(() => 'en'),
            setItem: vi.fn(),
            removeItem: vi.fn(),
            clear: vi.fn(),
            key: vi.fn(() => null),
            length: 0,
        }
        Object.defineProperty(window, 'localStorage', { value: localStorageMock, configurable: true })
    })

    it('does not clear first hub URL edit when hub URL required', async () => {
        renderWithProviders(
            <LoginPrompt
                baseUrl="https://app.example.com"
                serverUrl={null}
                setServerUrl={vi.fn((value: string) => ({ ok: true as const, value }))}
                clearServerUrl={vi.fn()}
                requireServerUrl={true}
                onLogin={vi.fn()}
            />
        )

        fireEvent.change(screen.getByPlaceholderText('Username'), { target: { value: 'admin' } })
        fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'correct-horse-battery' } })
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))

        const hubInput = await screen.findByPlaceholderText('https://hapi.example.com')
        expect(screen.getByText('Hub URL required. Please set it before signing in.')).toBeInTheDocument()

        fireEvent.change(hubInput, { target: { value: 'https://hub.example.com' } })

        expect(hubInput).toHaveValue('https://hub.example.com')
        expect(screen.queryByText('Hub URL required. Please set it before signing in.')).not.toBeInTheDocument()
    })
})

const REDIRECT_TEXT = 'Request was redirected'
const OPEN_BUTTON = `Open ${window.location.host}`

describe('LoginPrompt redirected hub requests', () => {
    let originalFetch: typeof globalThis.fetch
    let originalLocation: Location
    let assign: ReturnType<typeof vi.fn>

    beforeEach(() => {
        originalFetch = globalThis.fetch
        Object.defineProperty(window, 'localStorage', {
            value: {
                getItem: vi.fn(() => 'en'),
                setItem: vi.fn(),
                removeItem: vi.fn(),
                clear: vi.fn(),
                key: vi.fn(() => null),
                length: 0,
            },
            configurable: true,
        })
        assign = vi.fn()
        originalLocation = window.location
        Object.defineProperty(window, 'location', {
            configurable: true,
            value: { ...originalLocation, origin: originalLocation.origin, host: originalLocation.host, href: originalLocation.href, assign }
        })
    })

    afterEach(() => {
        globalThis.fetch = originalFetch
        Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
    })

    function mockRedirectedFetch() {
        // First attempt (redirect: 'manual') sees the redirect; the follow-up is blocked as cross-origin.
        // The mount-time auth status probe goes through the same proxy path.
        ;(globalThis as { fetch: unknown }).fetch = vi.fn((_url: unknown, init?: RequestInit) => init?.redirect === 'manual'
            ? Promise.resolve({ type: 'opaqueredirect', status: 0, ok: false } as Response)
            : Promise.reject(new TypeError('Failed to fetch')))
    }

    function renderPrompt(extra: Partial<React.ComponentProps<typeof LoginPrompt>> = {}) {
        return renderWithProviders(
            <LoginPrompt
                baseUrl={window.location.origin}
                serverUrl={null}
                setServerUrl={vi.fn((value: string) => ({ ok: true as const, value }))}
                clearServerUrl={vi.fn()}
                onLogin={vi.fn()}
                {...extra}
            />
        )
    }

    function submitToken(label = 'Sign In') {
        fireEvent.change(screen.getByPlaceholderText('Username'), { target: { value: 'admin' } })
        fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'correct-horse-battery' } })
        fireEvent.click(screen.getByRole('button', { name: label }))
    }

    it('shows the redirect notice and an open-hub button instead of "Failed to fetch"', async () => {
        mockRedirectedFetch()
        renderPrompt()

        submitToken()

        expect(await screen.findByText(REDIRECT_TEXT)).toBeInTheDocument()
        expect(screen.getByRole('button', { name: OPEN_BUTTON })).toBeInTheDocument()
        expect(screen.queryByText('Failed to fetch')).not.toBeInTheDocument()
    })

    it('opens the hub through a URL the service worker precache does not match', async () => {
        mockRedirectedFetch()
        renderPrompt()

        submitToken()
        fireEvent.click(await screen.findByRole('button', { name: OPEN_BUTTON }))

        expect(assign).toHaveBeenCalledTimes(1)
        expect(assign.mock.calls[0][0]).toMatch(new RegExp(`^${window.location.origin}/\\?hapi_reauth=\\d+$`))
    })

    it('shows the notice for a redirect error handed down by the parent', () => {
        renderPrompt({ error: AUTH_PROXY_REDIRECT_MESSAGE })

        expect(screen.getByText(REDIRECT_TEXT)).toBeInTheDocument()
        expect(screen.getByRole('button', { name: OPEN_BUTTON })).toBeInTheDocument()
    })

    it('opens the configured hub rather than the page origin', () => {
        const open = vi.spyOn(window, 'open').mockReturnValue(null)
        renderPrompt({ baseUrl: 'https://hub.example', error: AUTH_PROXY_REDIRECT_MESSAGE })

        fireEvent.click(screen.getByRole('button', { name: 'Open hub.example' }))

        expect(assign).not.toHaveBeenCalled()
        expect(open).toHaveBeenCalledTimes(1)
        expect(open.mock.calls[0][0]).toMatch(/^https:\/\/hub\.example\/\?hapi_reauth=\d+$/)
        open.mockRestore()
    })

    it('translates the notice and the button', () => {
        vi.mocked(window.localStorage.getItem).mockReturnValue('zh-CN')
        renderPrompt({ error: AUTH_PROXY_REDIRECT_MESSAGE })

        expect(screen.getByText('请求已被重定向')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: `打开 ${window.location.host}` })).toBeInTheDocument()
        expect(screen.queryByText(REDIRECT_TEXT)).not.toBeInTheDocument()
    })

    it('leaves other failures unchanged', async () => {
        ;(globalThis as { fetch: unknown }).fetch = vi.fn()
            .mockResolvedValue(new Response('nope', { status: 401, statusText: 'Unauthorized' }))
        renderPrompt()

        submitToken()

        expect(await screen.findByText(/Auth failed: HTTP 401|nope/)).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /^Open / })).not.toBeInTheDocument()
    })
})

describe('LoginPrompt two-factor step', () => {
    let originalFetch: typeof globalThis.fetch

    beforeEach(() => {
        originalFetch = globalThis.fetch
        Object.defineProperty(window, 'localStorage', {
            value: { getItem: vi.fn(() => 'en'), setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn(), key: vi.fn(() => null), length: 0 },
            configurable: true,
        })
    })

    afterEach(() => {
        globalThis.fetch = originalFetch
    })

    it('asks for the code after a correct password and sends it with the login', async () => {
        const bodies: Array<Record<string, unknown>> = []
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input)
            if (url.endsWith('/api/auth/status')) {
                return new Response(JSON.stringify({ setupRequired: false, passkeys: false }), { status: 200 })
            }
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>
            bodies.push(body)
            if (!body.totpCode) {
                return new Response(JSON.stringify({ error: 'Two-factor code required', code: 'totp_required' }), { status: 401 })
            }
            if (body.totpCode !== '123456') {
                return new Response(JSON.stringify({ error: 'Invalid two-factor code', code: 'invalid_totp' }), { status: 401 })
            }
            return new Response(JSON.stringify({ token: 'jwt', refreshToken: 'refresh-1', user: { id: 1 } }), { status: 200 })
        }) as typeof fetch
        const onLogin = vi.fn()
        renderWithProviders(
            <LoginPrompt baseUrl="https://hub.example.com" serverUrl={null} setServerUrl={vi.fn()} clearServerUrl={vi.fn()} onLogin={onLogin} />
        )

        fireEvent.change(screen.getByPlaceholderText('Username'), { target: { value: 'admin' } })
        fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'correct-horse-battery' } })
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))

        const codeInput = await screen.findByLabelText('Two-factor code')
        expect(screen.queryByPlaceholderText('Password')).not.toBeInTheDocument()
        fireEvent.change(codeInput, { target: { value: '000000' } })
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))
        expect(await screen.findByText('The code is not valid. Try the current one.')).toBeInTheDocument()

        fireEvent.change(screen.getByLabelText('Two-factor code'), { target: { value: '123456' } })
        fireEvent.click(screen.getByRole('button', { name: 'Sign In' }))
        await vi.waitFor(() => expect(onLogin).toHaveBeenCalledWith('refresh-1'))
        expect(bodies.at(-1)).toMatchObject({ username: 'admin', password: 'correct-horse-battery', totpCode: '123456' })
        expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).not.toBeInTheDocument()
    })
})
