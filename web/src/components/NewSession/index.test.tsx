import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import type { ApiClient } from '@/api/client'
import type { AgentAvailabilityEntry, ClaudeModelSummary, Machine } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'
import { saveNewSessionFormDraft } from './newSessionFormDraft'
import {
    loadPreferredLaunchSettings,
    savePreferredLaunchSettings
} from './preferences'

const mocks = vi.hoisted(() => ({
    spawnSession: vi.fn(),
    onSuccess: vi.fn(),
    notification: vi.fn(),
    checkPathsExists: vi.fn(),
    availableAgents: [{ agent: 'claude', available: true }] as AgentAvailabilityEntry[],
    directoryExists: undefined as boolean | undefined,
    claudeDialogSelection: ['claude-native-1'] as string[],
    claudeModels: [] as ClaudeModelSummary[],
    nextModelValue: 'opus',
    nextEffortValue: 'high',
    refetchSessions: vi.fn(),
    addToast: vi.fn(),
    recentPaths: [] as string[],
    lastUsedMachineId: null as string | null
}))

vi.mock('@/lib/use-translation', () => ({
    useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock('@/lib/toast-context', () => ({
    useToast: () => ({ addToast: mocks.addToast })
}))
vi.mock('@/hooks/usePlatform', () => ({
    usePlatform: () => ({ haptic: { notification: mocks.notification } })
}))
vi.mock('@/hooks/mutations/useSpawnSession', () => ({
    useSpawnSession: () => ({
        spawnSession: mocks.spawnSession,
        isPending: false,
        error: null
    })
}))
vi.mock('@/hooks/queries/useSessions', () => ({
    useSessions: () => ({ sessions: [], refetch: mocks.refetchSessions })
}))
vi.mock('@/hooks/useRecentPaths', () => ({
    useRecentPaths: () => ({
        getRecentPaths: () => mocks.recentPaths,
        addRecentPath: vi.fn(),
        getLastUsedMachineId: () => mocks.lastUsedMachineId,
        setLastUsedMachineId: vi.fn()
    })
}))
vi.mock('@/hooks/useMachinePathsExists', () => ({
    useMachinePathsExists: () => ({
        pathExistence: { 'C:\\repo': mocks.directoryExists, 'C:\\other': mocks.directoryExists },
        outsideWorkspaceRoots: new Set<string>(),
        checkPathsExists: mocks.checkPathsExists
    })
}))
vi.mock('@/hooks/queries/useAgentAvailability', () => ({
    // Mirror the real hook: no machineId → query disabled → empty agents, not loading.
    useAgentAvailability: (args: { machineId: string | null }) => ({
        agents: args.machineId ? mocks.availableAgents : [],
        isLoading: false,
        error: null,
        upgradeRequired: false,
        refetch: vi.fn()
    })
}))
vi.mock('@/hooks/useDirectorySuggestions', () => ({
    useDirectorySuggestions: () => []
}))
vi.mock('@/hooks/useActiveSuggestions', () => ({
    useActiveSuggestions: () => [[], -1, vi.fn(), vi.fn(), vi.fn()]
}))
vi.mock('@/hooks/queries/useClaudeModels', () => ({
    useClaudeModels: () => ({ availableModels: mocks.claudeModels })
}))
vi.mock('../../utils/formatRunnerSpawnError', () => ({
    formatRunnerSpawnError: () => null
}))
vi.mock('@/components/ClaudeSessionImportDialog', () => ({
    ClaudeSessionImportDialog: (props: { isOpen: boolean; sessions: Array<{ id: string }>; onConfirm: (ids: string[]) => Promise<void> }) => props.isOpen ? (
        <button type="button" data-testid="select-claude-history" disabled={props.sessions.length === 0} onClick={() => void props.onConfirm(mocks.claudeDialogSelection)}>
            select claude history
        </button>
    ) : null
}))
vi.mock('./DirectorySection', () => ({
    DirectorySection: (props: { directory: string; onDirectoryChange: (value: string) => void }) => (
        <button type="button" data-testid="change-directory" data-directory={props.directory} onClick={() => props.onDirectoryChange('C:\\other')} />
    )
}))
vi.mock('./MachineSelector', () => ({
    MachineSelector: (props: { machines: Machine[]; machineId: string | null; isDisabled: boolean; onChange: (machineId: string) => void }) => (
        <select
            aria-label="machine-selector"
            value={props.machineId ?? ''}
            disabled={props.isDisabled}
            onChange={(event) => props.onChange(event.target.value)}
        >
            {props.machines.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.id}</option>)}
        </select>
    )
}))
vi.mock('./SessionTypeSelector', () => ({ SessionTypeSelector: () => null }))
vi.mock('./PermissionField', () => ({
    PermissionField: (props: {
        value: string
        isDisabled: boolean
        onChange: (mode: string) => void
    }) => (
        <>
            <button type="button" data-testid="permission-mode" onClick={() => props.onChange('bypassPermissions')}>
                {props.value}
            </button>
            <button type="button" data-testid="permission-mode-plan" onClick={() => props.onChange('plan')}>
                {props.value}
            </button>
            <button type="button" data-testid="permission-mode-default" onClick={() => props.onChange('default')}>
                {props.value}
            </button>
        </>
    )
}))
vi.mock('./EffortField', () => ({
    EffortField: (props: { effort: string; onEffortChange: (value: string) => void }) => (
        <button type="button" data-testid="launch-effort" onClick={() => props.onEffortChange(mocks.nextEffortValue)}>
            {props.effort}
        </button>
    )
}))
vi.mock('./ModelSelector', () => ({
    ModelSelector: (props: {
        model: string
        options?: Array<{ value: string; label: string }>
        onModelChange: (model: string) => void
    }) => (
        <>
            <button type="button" data-testid="model" onClick={() => props.onModelChange(mocks.nextModelValue)}>
                {props.model}
            </button>
            <div data-testid="model-options">{props.options?.map((option) => option.label).join(',')}</div>
        </>
    )
}))
vi.mock('./ActionButtons', () => ({
    ActionButtons: (props: { onCreate: () => void; onCancel: () => void; onChooseFolder?: () => void; canCreate: boolean }) => (
        <>
            <button type="button" data-testid="create" disabled={!props.canCreate} onClick={props.onCreate}>create</button>
            <button type="button" data-testid="cancel" onClick={props.onCancel}>cancel</button>
            {props.onChooseFolder ? <button type="button" data-testid="browse" onClick={props.onChooseFolder}>browse</button> : null}
        </>
    )
}))

import { NewSession } from './index'

const machine = { id: 'machine-1' } as Machine
const api = {
    getHubSettings: vi.fn().mockResolvedValue({
        sessionSummaryContract: false,
        sessionSummaryInChat: false,
        peerSpawnDefaults: {
            agent: 'claude',
            permissionMode: 'default',
            models: { claude: 'sonnet' }
        }
    })
} as unknown as ApiClient

type HubDefaults = { agent: string; permissionMode: string; models: Partial<Record<string, string>> }

function renderWithQuery(ui: ReactElement, hub?: Partial<HubDefaults>) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    // Pre-seed hub settings so useQuery is warm on first paint — a late resolve
    // re-runs the preferred-launch effect and can wipe an in-test model pick.
    client.setQueryData(queryKeys.hubSettings, {
        sessionSummaryContract: false,
        sessionSummaryInChat: false,
        peerSpawnDefaults: {
            agent: 'claude',
            permissionMode: 'default',
            models: { claude: 'sonnet' },
            ...hub
        }
    })
    const wrap = (node: ReactElement) => (
        <QueryClientProvider client={client}>{node}</QueryClientProvider>
    )
    const result = render(wrap(ui))
    return {
        ...result,
        rerender: (node: ReactElement) => result.rerender(wrap(node))
    }
}

function renderDefault(hub?: Partial<HubDefaults>) {
    return renderWithQuery(
        <NewSession
            api={api}
            machines={[machine]}
            initialMachineId="machine-1"
            initialDirectory={'C:\\repo'}
            onSuccess={mocks.onSuccess}
            onCancel={() => {}}
        />,
        hub
    )
}

function renderWithSlowHub() {
    let resolveSettings!: (value: unknown) => void
    const deferred = new Promise((resolve) => {
        resolveSettings = resolve
    })
    const slowApi = {
        getHubSettings: vi.fn(() => deferred)
    } as unknown as ApiClient
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
        <QueryClientProvider client={client}>
            <NewSession
                api={slowApi}
                machines={[machine]}
                initialMachineId="machine-1"
                initialDirectory="C:\\repo"
                onSuccess={mocks.onSuccess}
                onCancel={() => {}}
            />
        </QueryClientProvider>
    )
    return async (peerSpawnDefaults: HubDefaults) => {
        await act(async () => {
            resolveSettings({
                sessionSummaryContract: false,
                sessionSummaryInChat: false,
                peerSpawnDefaults
            })
            await deferred
        })
    }
}

describe('NewSession (Claude)', () => {
    beforeEach(() => {
        localStorage.clear()
        sessionStorage.clear()
        mocks.spawnSession.mockReset()
        mocks.onSuccess.mockReset()
        mocks.notification.mockReset()
        mocks.checkPathsExists.mockReset()
        mocks.checkPathsExists.mockImplementation(async () => ({
            exists: { 'C:\\repo': mocks.directoryExists }
        }))
        mocks.availableAgents.splice(0, mocks.availableAgents.length, { agent: 'claude', available: true })
        mocks.directoryExists = true
        mocks.claudeDialogSelection = ['claude-native-1']
        mocks.claudeModels = []
        mocks.nextModelValue = 'opus'
        mocks.nextEffortValue = 'high'
        mocks.refetchSessions.mockReset()
        mocks.refetchSessions.mockResolvedValue(undefined)
        mocks.addToast.mockReset()
    })

    it('spawns a Claude session with the chosen model, effort, and permission mode', async () => {
        mocks.spawnSession.mockResolvedValue({ type: 'success', sessionId: 'claude-session' })
        renderDefault()

        await waitFor(() => expect(screen.getByTestId('model')).toHaveTextContent('sonnet'))
        fireEvent.click(screen.getByTestId('model'))
        fireEvent.click(screen.getByTestId('launch-effort'))
        fireEvent.click(screen.getByTestId('permission-mode-plan'))
        fireEvent.click(screen.getByTestId('create'))

        await waitFor(() => expect(mocks.onSuccess).toHaveBeenCalledWith('claude-session'))
        expect(mocks.spawnSession).toHaveBeenCalledWith({
            machineId: 'machine-1',
            directory: 'C:\\repo',
            agent: 'claude',
            model: 'opus',
            effort: 'high',
            permissionMode: 'plan',
            sessionType: 'simple',
            worktreeName: undefined
        })
    })

    it('blocks Create and says so when Claude is unavailable on the machine', async () => {
        mocks.availableAgents.splice(0, mocks.availableAgents.length, { agent: 'claude', available: false, reason: 'not_found' })
        renderDefault()

        expect(screen.getByText('newSession.noAvailableAgents')).toBeInTheDocument()
        expect(screen.getByTestId('create')).toBeDisabled()
    })

    it('saves the launch effort only after creation succeeds', async () => {
        mocks.spawnSession.mockResolvedValue({ type: 'success', sessionId: 'session-1' })
        renderDefault()

        fireEvent.click(screen.getByTestId('launch-effort'))
        fireEvent.click(screen.getByTestId('permission-mode'))
        expect(loadPreferredLaunchSettings('machine-1')).toBeNull()
        fireEvent.click(screen.getByTestId('create'))

        await waitFor(() => expect(mocks.onSuccess).toHaveBeenCalledWith('session-1'))
        expect(mocks.spawnSession).toHaveBeenCalledWith(expect.objectContaining({
            effort: 'high',
            permissionMode: 'bypassPermissions'
        }))
        // Model and permission are per-launch only; they reseed from the hub (#2063).
        expect(loadPreferredLaunchSettings('machine-1')).toEqual({ effort: 'high' })
    })

    it('does not save changed launch settings when creation fails', async () => {
        mocks.spawnSession.mockResolvedValue({ type: 'error', message: 'spawn failed' })
        renderDefault()

        fireEvent.click(screen.getByTestId('launch-effort'))
        fireEvent.click(screen.getByTestId('create'))

        await waitFor(() => expect(mocks.notification).toHaveBeenCalledWith('error'))
        expect(mocks.onSuccess).not.toHaveBeenCalled()
        expect(loadPreferredLaunchSettings('machine-1')).toBeNull()
    })

    it('keeps the browse-return draft ahead of the saved launch preference', async () => {
        savePreferredLaunchSettings('machine-1', { effort: 'low' })
        saveNewSessionFormDraft({
            model: 'opus',
            machineId: 'machine-1',
            effort: 'max',
            permissionMode: 'plan',
            sessionType: 'simple',
            worktreeName: ''
        })

        renderDefault()

        await waitFor(() => {
            expect(screen.getByTestId('model')).toHaveTextContent('opus')
            expect(screen.getByTestId('launch-effort')).toHaveTextContent('max')
            expect(screen.getByTestId('permission-mode')).toHaveTextContent('plan')
        })
    })

    it('does not carry a model or permission picked for one launch into the next New Session (#2063)', async () => {
        mocks.spawnSession.mockResolvedValue({ type: 'success', sessionId: 'session-1' })
        const first = renderDefault()
        await waitFor(() => expect(screen.getByTestId('model')).toHaveTextContent('sonnet'))

        fireEvent.click(screen.getByTestId('model'))
        fireEvent.click(screen.getByTestId('permission-mode'))
        await waitFor(() => expect(screen.getByTestId('create')).toBeEnabled())
        fireEvent.click(screen.getByTestId('create'))
        await waitFor(() => expect(mocks.onSuccess).toHaveBeenCalledWith('session-1'))
        expect(mocks.spawnSession).toHaveBeenCalledWith(expect.objectContaining({
            model: 'opus',
            permissionMode: 'bypassPermissions'
        }))
        first.unmount()

        renderDefault()
        await waitFor(() => {
            expect(screen.getByTestId('model')).toHaveTextContent('sonnet')
            expect(screen.getByTestId('permission-mode')).toHaveTextContent('default')
        })
    })

    it('applies a delayed hub permission default when nothing was edited', async () => {
        const resolveHub = renderWithSlowHub()
        expect(screen.getByTestId('permission-mode')).toHaveTextContent('default')

        await resolveHub({ agent: 'claude', permissionMode: 'yolo', models: { claude: 'haiku' } })

        await waitFor(() => {
            expect(screen.getByTestId('permission-mode')).toHaveTextContent('bypassPermissions')
            expect(screen.getByTestId('model')).toHaveTextContent('haiku')
        })
    })

    it('keeps an explicit model when hub settings resolve late', async () => {
        mocks.spawnSession.mockResolvedValue({ type: 'success', sessionId: 'session-1' })
        const resolveHub = renderWithSlowHub()

        fireEvent.click(screen.getByTestId('model'))
        expect(screen.getByTestId('model')).toHaveTextContent('opus')

        await resolveHub({ agent: 'claude', permissionMode: 'plan', models: { claude: 'haiku' } })

        await waitFor(() => expect(screen.getByTestId('model')).toHaveTextContent('opus'))
        await waitFor(() => expect(screen.getByTestId('create')).toBeEnabled())
        fireEvent.click(screen.getByTestId('create'))
        await waitFor(() => expect(mocks.onSuccess).toHaveBeenCalledWith('session-1'))
        expect(mocks.spawnSession).toHaveBeenCalledWith(expect.objectContaining({
            agent: 'claude',
            model: 'opus'
        }))
    })

    it('does not claim Agents are missing when no machine is connected', () => {
        renderWithQuery(
            <NewSession
                api={api}
                machines={[]}
                onSuccess={mocks.onSuccess}
                onCancel={() => {}}
            />
        )

        expect(screen.queryByText('newSession.noAvailableAgents')).not.toBeInTheDocument()
    })


    it('claims Agents are missing only after inspecting a connected machine', () => {
        mocks.availableAgents.splice(0, mocks.availableAgents.length)

        renderWithQuery(
            <NewSession
                api={api}
                machines={[machine]}
                initialMachineId="machine-1"
                initialDirectory="C:\\repo"
                onSuccess={mocks.onSuccess}
                onCancel={() => {}}
            />
        )

        expect(screen.getByText('newSession.noAvailableAgents')).toBeInTheDocument()
    })


    it('refuses a directory rejected by workspace-root validation', async () => {
        mocks.checkPathsExists.mockImplementation(async ([path]: string[]) => ({
            exists: { [path]: false },
            outsideWorkspaceRoots: [path]
        }))
        mocks.spawnSession.mockResolvedValue({ type: 'success', sessionId: 'unexpected' })

        renderWithQuery(
            <NewSession
                api={api}
                machines={[machine]}
                initialMachineId="machine-1"
                initialDirectory="C:\\repo"
                onSuccess={mocks.onSuccess}
                onCancel={() => {}}
            />
        )

        await waitFor(() => expect(screen.getByTestId('create')).toBeEnabled())
        fireEvent.click(screen.getByTestId('create'))

        await waitFor(() => expect(screen.getByText('newSession.directoryOutsideWorkspaceRoots')).toBeInTheDocument())
        expect(mocks.spawnSession).not.toHaveBeenCalled()
    })


    it('offers the machine Claude catalog and keeps a hub default model it no longer lists', async () => {
        mocks.claudeModels = [
            { value: 'default', displayName: 'Default (recommended)' },
            { value: 'opus', displayName: 'Opus 5.5' },
            { value: 'claude-opus-4-7', displayName: 'Opus 4.7' },
        ]

        renderWithQuery(
            <NewSession
                api={api}
                machines={[machine]}
                initialMachineId="machine-1"
                initialDirectory={'C:\\repo'}
                onSuccess={mocks.onSuccess}
                onCancel={() => {}}
            />,
            { models: { claude: 'claude-opus-4-1' } }
        )

        await waitFor(() => {
            expect(screen.getByTestId('model')).toHaveTextContent('claude-opus-4-1')
        })
        expect(screen.getByTestId('model-options').textContent?.split(',').slice(0, 4)).toEqual([
            'Default',
            'claude-opus-4-1 (newSession.claudeModel.notListed)',
            'Opus 5.5',
            'Opus 4.7',
        ])
    })


    it('drops a launch effort the newly picked Claude model does not offer', async () => {
        mocks.claudeModels = [
            { value: 'opus', displayName: 'Opus 5.5', effortLevels: ['high', 'xhigh'] },
            { value: 'haiku', displayName: 'Haiku 4.5', effortLevels: [] },
        ]
        mocks.nextModelValue = 'haiku'
        savePreferredLaunchSettings('machine-1', { effort: 'xhigh' })

        renderWithQuery(
            <NewSession
                api={api}
                machines={[machine]}
                initialMachineId="machine-1"
                initialDirectory={'C:\\repo'}
                onSuccess={mocks.onSuccess}
                onCancel={() => {}}
            />,
            { models: { claude: 'opus' } }
        )

        await waitFor(() => {
            expect(screen.getByTestId('launch-effort')).toHaveTextContent('xhigh')
        })
        fireEvent.click(screen.getByTestId('model'))

        await waitFor(() => {
            expect(screen.getByTestId('model')).toHaveTextContent('haiku')
            expect(screen.getByTestId('launch-effort')).toHaveTextContent('auto')
        })
    })


    it('drops a remembered launch effort the hub default Claude model does not offer', async () => {
        mocks.claudeModels = [
            { value: 'haiku', displayName: 'Haiku 4.5', effortLevels: [] },
        ]
        savePreferredLaunchSettings('machine-1', { effort: 'high' })

        renderWithQuery(
            <NewSession
                api={api}
                machines={[machine]}
                initialMachineId="machine-1"
                initialDirectory={'C:\\repo'}
                onSuccess={mocks.onSuccess}
                onCancel={() => {}}
            />,
            { models: { claude: 'haiku' } }
        )

        await waitFor(() => {
            expect(screen.getByTestId('model')).toHaveTextContent('haiku')
            expect(screen.getByTestId('launch-effort')).toHaveTextContent('auto')
        })
    })


    it('spawns only once when Create is activated twice during directory validation', async () => {
        let finishDirectoryCheck!: (result: { exists: Record<string, boolean> }) => void
        mocks.checkPathsExists.mockReturnValue(new Promise((resolve) => {
            finishDirectoryCheck = resolve
        }))
        mocks.spawnSession.mockResolvedValue({ type: 'success', sessionId: 'session-1' })

        renderWithQuery(
            <NewSession
                api={api}
                machines={[machine]}
                initialMachineId="machine-1"
                initialDirectory="C:\\repo"
                onSuccess={mocks.onSuccess}
                onCancel={() => {}}
            />
        )

        const create = screen.getByTestId('create')
        fireEvent.click(create)
        fireEvent.click(create)
        finishDirectoryCheck({ exists: { 'C:\\repo': true } })

        await waitFor(() => expect(mocks.onSuccess).toHaveBeenCalledWith('session-1'))
        expect(mocks.checkPathsExists).toHaveBeenCalledTimes(1)
        expect(mocks.spawnSession).toHaveBeenCalledTimes(1)
    })


    it('imports the selected Claude history with the chosen launch settings before reopening it', async () => {
        savePreferredLaunchSettings('machine-1', { effort: 'high' })
        const calls: string[] = []
        const claudeApi = {
            getClaudeSessions: vi.fn().mockResolvedValue({
                success: true,
                machineId: 'machine-1',
                sessions: [{
                    id: 'claude-native-1',
                    title: 'Existing Claude session',
                    cwd: 'C:\\repo',
                    file: 'C:\\claude-native-1.jsonl',
                    modifiedAt: 1,
                    messageCount: 2
                }]
            }),
            importClaudeSessions: vi.fn().mockImplementation(async () => {
                calls.push('import')
                return {
                    success: true,
                    machineId: 'machine-1',
                    results: [{ claudeSessionId: 'claude-native-1', hapiSessionId: 'hapi-claude-1', action: 'created', appended: 2 }]
                }
            }),
            reopenSession: vi.fn().mockImplementation(async () => {
                calls.push('reopen')
                return { ok: true, sessionId: 'hapi-claude-1', resumed: true }
            })
        } as unknown as ApiClient

        renderWithQuery(
            <NewSession
                api={claudeApi}
                machines={[machine]}
                initialMachineId="machine-1"
                initialDirectory="C:\\repo"
                onSuccess={mocks.onSuccess}
                onCancel={() => {}}
            />
        )

        fireEvent.click(screen.getByTestId('permission-mode-plan'))
        fireEvent.click(screen.getByRole('button', { name: 'claudeImport.inline.choose' }))
        await waitFor(() => expect(screen.getByTestId('select-claude-history')).toBeEnabled())
        fireEvent.click(screen.getByTestId('select-claude-history'))
        fireEvent.click(screen.getByTestId('create'))

        await waitFor(() => expect(mocks.onSuccess).toHaveBeenCalledWith('hapi-claude-1'))
        expect(claudeApi.importClaudeSessions).toHaveBeenCalledWith({
            sessionIds: ['claude-native-1'],
            cwd: 'C:\\repo',
            machineId: 'machine-1',
            model: 'sonnet',
            effort: 'high',
            permissionMode: 'plan'
        })
        expect(calls).toEqual(['import', 'reopen'])
        expect(mocks.spawnSession).not.toHaveBeenCalled()
    })


    it('keeps Create disabled while getHubSettings is pending', async () => {
        localStorage.clear()
        const deferred = new Promise(() => {})
        const slowApi = {
            getHubSettings: vi.fn(() => deferred)
        } as unknown as ApiClient

        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
        render(
            <QueryClientProvider client={client}>
                <NewSession
                    api={slowApi}
                    machines={[machine]}
                    initialMachineId="machine-1"
                    initialDirectory="C:\\repo"
                    onSuccess={mocks.onSuccess}
                    onCancel={() => {}}
                />
            </QueryClientProvider>
        )

        expect(screen.getByTestId('create')).toBeDisabled()
        fireEvent.click(screen.getByTestId('create'))
        expect(mocks.spawnSession).not.toHaveBeenCalled()
    })


    it('keeps an explicit Default permission when hub settings resolve after the edit', async () => {
        localStorage.clear()
        let resolveSettings!: (value: unknown) => void
        const deferred = new Promise((resolve) => {
            resolveSettings = resolve
        })
        const slowApi = {
            getHubSettings: vi.fn(() => deferred)
        } as unknown as ApiClient

        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
        render(
            <QueryClientProvider client={client}>
                <NewSession
                    api={slowApi}
                    machines={[machine]}
                    initialMachineId="machine-1"
                    initialDirectory="C:\\repo"
                    onSuccess={mocks.onSuccess}
                    onCancel={() => {}}
                />
            </QueryClientProvider>
        )

        // Explicit Default (same value as mount default) must still count as an edit.
        fireEvent.click(screen.getByTestId('permission-mode-default'))
        expect(screen.getByTestId('permission-mode')).toHaveTextContent('default')

        await act(async () => {
            resolveSettings({
                sessionSummaryContract: false,
                sessionSummaryInChat: false,
                peerSpawnDefaults: {
                    agent: 'claude',
                    permissionMode: 'bypassPermissions',
                    models: { claude: 'sonnet' }
                }
            })
            await deferred
        })

        await waitFor(() => {
            expect(screen.getByTestId('permission-mode')).toHaveTextContent('default')
        })
    })

    it('leaves the folder empty with a hub default directory instead of reusing the last path (SOF-34)', async () => {
        mocks.recentPaths = ['/home/kevin/projekte-dev/test']
        mocks.lastUsedMachineId = 'machine-1'
        try {
            const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
            client.setQueryData(queryKeys.hubSettings, {
                sessionSummaryContract: false,
                sessionSummaryInChat: false,
                peerSpawnDefaults: { agent: 'claude', permissionMode: 'default', models: {} },
                defaultSessionBaseDir: '/home/kevin/projekte-dev'
            })
            render(
                <QueryClientProvider client={client}>
                    <NewSession api={api} machines={[machine]} onSuccess={mocks.onSuccess} onCancel={() => {}} />
                </QueryClientProvider>
            )
            await waitFor(() => expect(screen.getByTestId('change-directory')).toHaveAttribute('data-directory', ''))
        } finally {
            mocks.recentPaths = []
            mocks.lastUsedMachineId = null
        }
    })
})
