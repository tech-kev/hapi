import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { apiErrorMessage } from '@/api/client'
import type { Machine } from '@/types/api'
import { getClaudeDefaultEffortForModel, getClaudeEffortLevelsForModel, resolveClaudeEffortForModel } from '@hapi/protocol'
import type { PermissionMode } from '@hapi/protocol'
import { usePlatform } from '@/hooks/usePlatform'
import { useMachinePathsExists } from '@/hooks/useMachinePathsExists'
import { useSpawnSession } from '@/hooks/mutations/useSpawnSession'
import { useClaudeModels } from '@/hooks/queries/useClaudeModels'
import { getClaudeLaunchModelOptions } from '@/components/AssistantChat/modelOptions'
import { getClaudeComposerEffortOptions } from '@/components/AssistantChat/claudeEffortOptions'
import { useAgentAvailability } from '@/hooks/queries/useAgentAvailability'
import { useSessions } from '@/hooks/queries/useSessions'
import { useActiveSuggestions, type Suggestion } from '@/hooks/useActiveSuggestions'
import { useDirectorySuggestions } from '@/hooks/useDirectorySuggestions'
import { useRecentPaths } from '@/hooks/useRecentPaths'
import { useTranslation } from '@/lib/use-translation'
import { queryKeys } from '@/lib/query-keys'
import {
    clearNewSessionFormDraft,
    loadNewSessionFormDraft,
    newSessionDraftMatchesMachine,
    saveNewSessionFormDraft,
    shouldRestoreNewSessionFormDraft
} from './newSessionFormDraft'
import type { LaunchEffort, SessionType } from './types'
import { ActionButtons } from './ActionButtons'
import { ClaudeImportActions } from './ClaudeImportActions'
import { DirectorySection } from './DirectorySection'
import { MachineSelector } from './MachineSelector'
import { ModelSelector } from './ModelSelector'
import { EffortField } from './EffortField'
import {
    loadPreferredLaunchSettings,
    resolvePreferredLaunchSettings,
    savePreferredLaunchSettings,
    seedNewSessionFromPeerSpawnDefaults,
} from './preferences'
import { SessionTypeSelector } from './SessionTypeSelector'
import { PermissionField } from './PermissionField'
import { ClaudeSessionImportDialog } from '@/components/ClaudeSessionImportDialog'
import { useLocalSessionImport } from '@/hooks/useLocalSessionImport'
import type { LocalSessionImportApi, LocalSessionListItem } from '@/lib/localSessionImport'
import { formatRunnerSpawnError } from '../../utils/formatRunnerSpawnError'
import { useToast } from '@/lib/toast-context'

/** The only agent this build creates sessions for. */
const AGENT = 'claude' as const

export function NewSession(props: {
    api: ApiClient
    machines: Machine[]
    isLoading?: boolean
    onSuccess: (sessionId: string) => void
    onCancel: () => void
    onChooseFolder?: (args: { machineId: string | null; directory: string }) => void
    initialDirectory?: string
    initialMachineId?: string
}) {
    const { haptic } = usePlatform()
    const { t } = useTranslation()
    const { addToast } = useToast()
    const { spawnSession, isPending, error: spawnError } = useSpawnSession(props.api)
    const { sessions, refetch: refetchSessions } = useSessions(props.api)
    const { getRecentPaths, addRecentPath, getLastUsedMachineId, setLastUsedMachineId } = useRecentPaths()
    const hubSettingsQuery = useQuery({
        queryKey: queryKeys.hubSettings,
        queryFn: async () => props.api.getHubSettings(),
        staleTime: 30_000,
        retry: false
    })
    const queryClient = useQueryClient()
    const hubPeerSpawnDefaults = hubSettingsQuery.data?.peerSpawnDefaults
    // Block Create until hub peerSpawnDefaults settle once. Fresh browsers would
    // otherwise POST mount defaults (default permission) before seeding and bypass a
    // restrictive hub config. Errors unlock Create with local defaults.
    const hubDefaultsPending = hubSettingsQuery.isPending
    const seededFromHubRef = useRef(false)
    // Hub permission mode / model for preferred-launch restore — read via ref so a
    // late getHubSettings resolve does not re-run the effect and wipe edits.
    const hubPermissionModeRef = useRef(hubPeerSpawnDefaults?.permissionMode)
    hubPermissionModeRef.current = hubPeerSpawnDefaults?.permissionMode
    const hubModelsRef = useRef(hubPeerSpawnDefaults?.models)
    hubModelsRef.current = hubPeerSpawnDefaults?.models

    const [machineId, setMachineId] = useState<string | null>(props.initialMachineId ?? null)
    const [directory, setDirectory] = useState(props.initialDirectory ?? '')
    const [suppressSuggestions, setSuppressSuggestions] = useState(false)
    const [isDirectoryFocused, setIsDirectoryFocused] = useState(false)
    const [model, setModel] = useState('auto')
    const editedPermissionRef = useRef(false)
    const editedModelRef = useRef(false)
    const [effort, setEffort] = useState<LaunchEffort>('auto')
    const [permissionMode, setPermissionMode] = useState<PermissionMode>('default')
    const [sessionType, setSessionType] = useState<SessionType>('simple')
    const [worktreeName, setWorktreeName] = useState('')
    const [directoryCreationConfirmed, setDirectoryCreationConfirmed] = useState(false)
    // SOF-22: edited instructions for the chosen folder; null = show the stored ones.
    const [folderInstructions, setFolderInstructions] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    const claudeImportApiAdapter = useMemo<LocalSessionImportApi>(() => ({
        getLocalSessions: (_flavor, cwd, adapterMachineId) => props.api.getClaudeSessions(cwd ?? null, adapterMachineId ?? null),
        importLocalSessions: (_flavor, payload) => props.api.importClaudeSessions(payload)
    }), [props.api])
    const claudeImport = useLocalSessionImport({
        api: claudeImportApiAdapter,
        flavor: AGENT,
        directory,
        machineId,
        auto: false
    })
    const [selectedClaudeImportSessionId, setSelectedClaudeImportSessionId] = useState<string | null>(null)
    const [isImportingClaudeSession, setIsImportingClaudeSession] = useState(false)
    const [isBulkImportingClaudeSessions, setIsBulkImportingClaudeSessions] = useState(false)
    const [isClaudeImportDialogOpen, setIsClaudeImportDialogOpen] = useState(false)
    const [isCreating, setIsCreating] = useState(false)
    const createInFlightRef = useRef(false)
    const isFormDisabled = Boolean(
        isCreating
        || isPending
        || props.isLoading
        || isImportingClaudeSession
        || isBulkImportingClaudeSessions
    )
    const worktreeInputRef = useRef<HTMLInputElement>(null)
    const preserveRestoredDraftRef = useRef(false)

    useEffect(() => {
        if (sessionType === 'worktree') {
            worktreeInputRef.current?.focus()
        }
    }, [sessionType])

    useEffect(() => {
        if (props.initialDirectory !== undefined) {
            setDirectory(props.initialDirectory)
        }
    }, [props.initialDirectory])

    useEffect(() => {
        if (props.initialMachineId !== undefined) {
            setMachineId(props.initialMachineId)
        }
    }, [props.initialMachineId])

    const restoredFromBrowseRef = useRef(false)
    useEffect(() => {
        if (restoredFromBrowseRef.current) {
            return
        }
        if (!shouldRestoreNewSessionFormDraft({
            initialDirectory: props.initialDirectory,
            initialMachineId: props.initialMachineId
        })) {
            return
        }
        const draft = loadNewSessionFormDraft()
        if (!draft) {
            return
        }
        const targetMachineId = props.initialMachineId ?? machineId
        if (!newSessionDraftMatchesMachine(draft, targetMachineId)) {
            clearNewSessionFormDraft()
            return
        }
        restoredFromBrowseRef.current = true
        preserveRestoredDraftRef.current = true
        setModel(draft.model)
        setEffort(draft.effort)
        setPermissionMode(draft.permissionMode)
        setSessionType(draft.sessionType)
        setWorktreeName(draft.worktreeName)
        clearNewSessionFormDraft()
    }, [
        props.initialDirectory,
        props.initialMachineId,
        machineId
    ])

    // Seed from hub peerSpawnDefaults once (Settings → General).
    // Browse-draft restore wins; explicit form edits after seed are not overwritten.
    useEffect(() => {
        if (seededFromHubRef.current || restoredFromBrowseRef.current || !hubPeerSpawnDefaults) {
            return
        }
        seededFromHubRef.current = true
        const seeded = seedNewSessionFromPeerSpawnDefaults(hubPeerSpawnDefaults)
        if (!editedPermissionRef.current) {
            setPermissionMode(seeded.permissionMode)
        }
        if (!editedModelRef.current && seeded.model) {
            setModel(seeded.model)
        }
    }, [hubPeerSpawnDefaults])

    // SOF-34: with a hub default directory every new session asks for a fresh
    // folder name; the last path stays one click away in "Recent".
    const defaultBaseDir = hubSettingsQuery.data?.defaultSessionBaseDir ?? null
    const defaultBaseDirRef = useRef(defaultBaseDir)
    defaultBaseDirRef.current = defaultBaseDir
    const autoFilledDirectoryRef = useRef<string | null>(null)
    const prefillRecentDirectory = useCallback((path: string) => {
        if (defaultBaseDirRef.current) return
        autoFilledDirectoryRef.current = path
        setDirectory(path)
    }, [])
    useEffect(() => {
        // Settings can arrive after the machine list already prefilled a path.
        if (defaultBaseDir && autoFilledDirectoryRef.current !== null) {
            setDirectory((current) => (current === autoFilledDirectoryRef.current ? '' : current))
            autoFilledDirectoryRef.current = null
        }
    }, [defaultBaseDir])

    useEffect(() => {
        if (props.machines.length === 0) return
        if (machineId && props.machines.find((m) => m.id === machineId)) return

        const lastUsed = getLastUsedMachineId()
        const foundLast = lastUsed ? props.machines.find((m) => m.id === lastUsed) : null

        if (foundLast) {
            setMachineId(foundLast.id)
            if (!props.initialDirectory) {
                const paths = getRecentPaths(foundLast.id)
                if (paths[0]) prefillRecentDirectory(paths[0])
            }
        } else if (props.machines[0]) {
            setMachineId(props.machines[0].id)
        }
    }, [props.machines, machineId, getLastUsedMachineId, getRecentPaths, props.initialDirectory])

    const selectedMachine = useMemo(
        () => (machineId ? props.machines.find((machine) => machine.id === machineId) ?? null : null),
        [machineId, props.machines]
    )
    const agentAvailability = useAgentAvailability({
        api: props.api,
        machineId,
    })
    const claudeAvailability = machineId && !agentAvailability.isLoading && !agentAvailability.error
        ? agentAvailability.agents.find((entry) => entry.agent === AGENT) ?? null
        : null
    const claudeAvailable = claudeAvailability?.available === true
    const runnerSpawnError = useMemo(
        () => formatRunnerSpawnError(selectedMachine),
        [selectedMachine]
    )

    const recentPaths = useMemo(
        () => getRecentPaths(machineId),
        [getRecentPaths, machineId]
    )

    const trimmedDirectory = directory.trim()
    const storedFolderInstructions = hubSettingsQuery.data?.folderPrompts?.[trimmedDirectory.replace(/\/+$/, '')] ?? ''
    // Edits belong to the folder they were made for.
    useEffect(() => setFolderInstructions(null), [trimmedDirectory])
    const deferredDirectory = useDeferredValue(trimmedDirectory)
    const allPaths = useDirectorySuggestions(machineId, sessions, recentPaths)

    const pathsToCheck = useMemo(
        () => Array.from(new Set([
            ...(deferredDirectory ? [deferredDirectory] : []),
            ...allPaths
        ])).slice(0, 1000),
        [allPaths, deferredDirectory]
    )

    const { pathExistence, outsideWorkspaceRoots, checkPathsExists } = useMachinePathsExists(
        props.api,
        machineId,
        pathsToCheck
    )

    const verifiedPaths = useMemo(
        () => allPaths.filter((path) => pathExistence[path]),
        [allPaths, pathExistence]
    )

    const claudeModelsState = useClaudeModels({
        api: props.api,
        machineId,
        enabled: Boolean(machineId)
    })
    const claudeModelOptions = useMemo(
        () => getClaudeLaunchModelOptions(claudeModelsState.availableModels, model, t('newSession.claudeModel.notListed'), t('misc.otherModels')),
        [claudeModelsState.availableModels, model, t]
    )
    const claudeEffortOptions = useMemo(() => {
        const selectedModel = model === 'auto' ? null : model
        const levels = getClaudeEffortLevelsForModel(selectedModel, claudeModelsState.availableModels)
        const defaultEffort = getClaudeDefaultEffortForModel(selectedModel, claudeModelsState.availableModels)
        return levels
            ? getClaudeComposerEffortOptions(effort, levels, defaultEffort).map((option) => ({ value: option.value ?? 'auto', label: option.label }))
            : undefined
    }, [claudeModelsState.availableModels, model, effort])
    // However the model got here (picked, restored from a preference or a
    // draft, or the catalog arriving after it), an effort that model does not
    // offer is dropped.
    useEffect(() => {
        const nextEffort = resolveClaudeEffortForModel(
            effort === 'auto' ? null : effort,
            model === 'auto' ? null : model,
            claudeModelsState.availableModels
        )
        if ((nextEffort ?? 'auto') !== effort) {
            setEffort('auto')
        }
    }, [claudeModelsState.availableModels, model, effort])

    useEffect(() => {
        if (!machineId || preserveRestoredDraftRef.current) {
            return
        }

        const preferred = resolvePreferredLaunchSettings(
            loadPreferredLaunchSettings(machineId),
            hubPermissionModeRef.current
        )

        // Model always seeds from the hub default (Settings → Agents), never last-used.
        setModel(hubModelsRef.current?.claude?.trim() || 'auto')
        setEffort(preferred.effort)
        setPermissionMode(preferred.permissionMode)
    }, [machineId])

    const currentDirectoryExists = trimmedDirectory ? pathExistence[trimmedDirectory] : undefined
    const directoryOutsideWorkspaceRoots = trimmedDirectory
        ? outsideWorkspaceRoots.has(trimmedDirectory)
        : false
    const needsDirectoryCreationWarning = !directoryOutsideWorkspaceRoots
        && sessionType === 'simple'
        && trimmedDirectory !== ''
        && currentDirectoryExists === false
    const missingWorktreeDirectory = !directoryOutsideWorkspaceRoots
        && sessionType === 'worktree'
        && trimmedDirectory !== ''
        && currentDirectoryExists === false
    const directoryStatusMessage = directoryOutsideWorkspaceRoots
        ? t('newSession.directoryOutsideWorkspaceRoots')
        : missingWorktreeDirectory
        ? t('session.directoryMissingWorktree')
        : needsDirectoryCreationWarning
            ? (
                directoryCreationConfirmed
                    ? t('session.directoryMissingSimpleConfirm')
                    : t('session.directoryMissingSimple')
            )
            : null
    const directoryStatusTone = directoryOutsideWorkspaceRoots || missingWorktreeDirectory
        ? 'error'
        : needsDirectoryCreationWarning
            ? 'warning'
            : null
    const createLabel = needsDirectoryCreationWarning && directoryCreationConfirmed
        ? t('session.createAndCreateDirectory')
        : undefined

    useEffect(() => {
        setDirectoryCreationConfirmed(false)
    }, [machineId, sessionType, trimmedDirectory])

    const getSuggestions = useCallback(async (query: string): Promise<Suggestion[]> => {
        const lowered = query.toLowerCase()
        return verifiedPaths
            .filter((path) => path.toLowerCase().includes(lowered))
            .slice(0, 8)
            .map((path) => ({
                key: path,
                text: path,
                label: path
            }))
    }, [verifiedPaths])

    const activeQuery = (!isDirectoryFocused || suppressSuggestions) ? null : directory

    const [suggestions, selectedIndex, moveUp, moveDown, clearSuggestions] = useActiveSuggestions(
        activeQuery,
        getSuggestions,
        { allowEmptyQuery: true, autoSelectFirst: false }
    )

    // Keep the inline selection consistent with the loaded session list:
    // a refresh that drops or errors clears the stale pick.
    useEffect(() => {
        setSelectedClaudeImportSessionId((current) => current && claudeImport.sessions.some((session) => session.id === current) ? current : null)
    }, [claudeImport.sessions])

    const formatClaudeImportError = useCallback((code?: string, message?: string): string => {
        if (code === 'transcript_diverged') return t('claudeImport.error.diverged')
        if (code === 'already_in_hapi') return t('claudeImport.error.alreadyImported')
        if (code === 'session_active') return t('claudeImport.error.active')
        return message?.trim() || t('claudeImport.failed.body')
    }, [t])

    const handleBulkImportClaudeSessions = useCallback(async (sessionIds: string[]) => {
        if (isBulkImportingClaudeSessions || claudeImport.isLoading) return
        setIsBulkImportingClaudeSessions(true)
        try {
            const result = await props.api.importClaudeSessions({
                sessionIds,
                cwd: trimmedDirectory || null,
                machineId: claudeImport.machineId ?? machineId
            })
            const importedCount = result.results.filter((item) => item.hapiSessionId && !item.error && (item.action === 'created' || (item.appended ?? 0) > 0)).length
            const failed = result.results.filter((item) => item.error)
            if (importedCount > 0) {
                addToast({
                    title: t('claudeImport.success.title'),
                    body: t('claudeImport.success.body', { n: importedCount }),
                    sessionId: '',
                    url: ''
                })
                await refetchSessions()
                await claudeImport.refresh()
            }
            if (failed.length > 0) {
                const first = failed[0]!.error!
                addToast({
                    title: t('claudeImport.failed.title'),
                    body: t('claudeImport.failed.partial', {
                        failed: failed.length,
                        reason: formatClaudeImportError(first.code, first.message)
                    }),
                    sessionId: '',
                    url: ''
                })
                return
            }
            setIsClaudeImportDialogOpen(false)
            setSelectedClaudeImportSessionId(null)
        } catch (importError) {
            addToast({
                title: t('claudeImport.failed.title'),
                body: apiErrorMessage(importError, t('claudeImport.failed.body')),
                sessionId: '',
                url: ''
            })
        } finally {
            setIsBulkImportingClaudeSessions(false)
        }
    }, [
        addToast,
        claudeImport.isLoading,
        claudeImport.machineId,
        claudeImport.refresh,
        formatClaudeImportError,
        isBulkImportingClaudeSessions,
        machineId,
        props.api,
        refetchSessions,
        t,
        trimmedDirectory
    ])

    const selectedClaudeImportSession = useMemo(
        () => claudeImport.sessions.find((session) => session.id === selectedClaudeImportSessionId) ?? null,
        [claudeImport.sessions, selectedClaudeImportSessionId]
    )

    const handleMachineChange = useCallback((newMachineId: string) => {
        preserveRestoredDraftRef.current = false
        setMachineId(newMachineId)
        setModel('auto')
        setSelectedClaudeImportSessionId(null)
        const paths = getRecentPaths(newMachineId)
        if (paths[0]) {
            prefillRecentDirectory(paths[0])
        } else {
            setDirectory('')
        }
    }, [getRecentPaths, prefillRecentDirectory])

    const handleChooseFolderClick = useCallback(() => {
        if (!props.onChooseFolder) {
            return
        }
        saveNewSessionFormDraft({
            model,
            machineId,
            effort,
            permissionMode,
            sessionType,
            worktreeName
        })
        props.onChooseFolder({ machineId, directory: trimmedDirectory })
    }, [
        props.onChooseFolder,
        model,
        machineId,
        effort,
        permissionMode,
        sessionType,
        worktreeName,
        trimmedDirectory
    ])

    const handleSelectClaudeImportSession = useCallback((session: LocalSessionListItem) => {
        setSelectedClaudeImportSessionId(session.id)
        if (session.cwd?.trim()) setDirectory(session.cwd.trim())
    }, [])

    const handlePathClick = useCallback((path: string) => {
        setDirectory(path)
    }, [])

    const handleSuggestionSelect = useCallback((index: number) => {
        const suggestion = suggestions[index]
        if (suggestion) {
            setDirectory(suggestion.text)
            clearSuggestions()
            setSuppressSuggestions(true)
        }
    }, [suggestions, clearSuggestions])

    const handleDirectoryChange = useCallback((value: string) => {
        setSuppressSuggestions(false)
        setDirectory(value)
    }, [])

    const handleDirectoryFocus = useCallback(() => {
        setSuppressSuggestions(false)
        setIsDirectoryFocused(true)
    }, [])

    const handleDirectoryBlur = useCallback(() => {
        setIsDirectoryFocused(false)
    }, [])

    const handleDirectoryKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
        if (suggestions.length === 0) return

        if (event.key === 'ArrowUp') {
            event.preventDefault()
            moveUp()
        }

        if (event.key === 'ArrowDown') {
            event.preventDefault()
            moveDown()
        }

        if (event.key === 'Enter' || event.key === 'Tab') {
            if (selectedIndex >= 0) {
                event.preventDefault()
                handleSuggestionSelect(selectedIndex)
            }
        }

        if (event.key === 'Escape') {
            clearSuggestions()
        }
    }, [suggestions, selectedIndex, moveUp, moveDown, clearSuggestions, handleSuggestionSelect])

    async function handleCreate() {
        if (!machineId || !trimmedDirectory || createInFlightRef.current) return
        if (hubDefaultsPending) return

        createInFlightRef.current = true
        setIsCreating(true)
        setError(null)
        try {
            if (!claudeAvailable) {
                haptic.notification('error')
                setError(t('newSession.agentUnavailable'))
                return
            }
            const existsResult = await checkPathsExists([trimmedDirectory])
            if (existsResult.outsideWorkspaceRoots?.includes(trimmedDirectory)) {
                haptic.notification('error')
                setError(t('newSession.directoryOutsideWorkspaceRoots'))
                return
            }
            const directoryExists = existsResult.exists[trimmedDirectory]

            if (sessionType === 'worktree' && directoryExists === false) {
                haptic.notification('error')
                setError(t('session.directoryMissingWorktree'))
                return
            }

            if (sessionType === 'simple' && directoryExists === false && !directoryCreationConfirmed) {
                setDirectoryCreationConfirmed(true)
                return
            }

            const resolvedModel = model !== 'auto' ? model : undefined
            const resolvedEffort = effort !== 'auto' ? effort : undefined

            // Saved before the spawn so the first session already starts with them.
            if (folderInstructions !== null && folderInstructions.trim() !== storedFolderInstructions.trim()) {
                const updated = await props.api.updateHubSettings({
                    folderPrompt: { path: trimmedDirectory, prompt: folderInstructions.trim() || null }
                })
                queryClient.setQueryData(queryKeys.hubSettings, updated)
                setFolderInstructions(null)
            }

            if (selectedClaudeImportSession) {
                setIsImportingClaudeSession(true)
                // The reopen launches with the persisted session config, so the
                // form's selections go through the import first.
                const result = await props.api.importClaudeSessions({
                    sessionIds: [selectedClaudeImportSession.id],
                    cwd: selectedClaudeImportSession.cwd ?? trimmedDirectory,
                    machineId: claudeImport.machineId ?? machineId,
                    model: resolvedModel ?? null,
                    effort: resolvedEffort ?? null,
                    permissionMode
                })
                const imported = result.results.find((item) => item.claudeSessionId === selectedClaudeImportSession.id)
                if (imported?.error) {
                    setIsImportingClaudeSession(false)
                    haptic.notification('error')
                    setError(formatClaudeImportError(imported.error.code, imported.error.message))
                    return
                }
                if (!imported?.hapiSessionId) throw new Error(result.error || t('claudeImport.failed.body'))
                const reopened = await props.api.reopenSession(imported.hapiSessionId)
                haptic.notification('success')
                savePreferredLaunchSettings(machineId, { effort })
                clearNewSessionFormDraft()
                setLastUsedMachineId(machineId)
                addRecentPath(machineId, trimmedDirectory)
                props.onSuccess(reopened.sessionId)
                return
            }

            const result = await spawnSession({
                machineId,
                directory: trimmedDirectory,
                agent: AGENT,
                model: resolvedModel,
                effort: resolvedEffort,
                permissionMode,
                sessionType,
                worktreeName: sessionType === 'worktree' ? (worktreeName.trim() || undefined) : undefined,
            })

            if (result.type === 'success') {
                haptic.notification('success')
                // The hub took the folder out of the archive (SOF-20).
                void queryClient.invalidateQueries({ queryKey: queryKeys.hubSettings })
                savePreferredLaunchSettings(machineId, { effort })
                clearNewSessionFormDraft()
                setLastUsedMachineId(machineId)
                addRecentPath(machineId, trimmedDirectory)
                props.onSuccess(result.sessionId)
                return
            }

            haptic.notification('error')
            setError(result.message)
        } catch (e) {
            setIsImportingClaudeSession(false)
            haptic.notification('error')
            setError(apiErrorMessage(e, 'Failed to create session'))
        } finally {
            createInFlightRef.current = false
            setIsCreating(false)
        }
    }

    const canCreate = Boolean(
        machineId
        && trimmedDirectory
        && !isFormDisabled
        && !missingWorktreeDirectory
        && !directoryOutsideWorkspaceRoots
        && !agentAvailability.isLoading
        && !agentAvailability.error
        && claudeAvailable
        && !hubDefaultsPending
    )

    return (
        <div className="flex flex-col divide-y divide-[var(--app-divider)] [&>div]:pr-[10px] lg:[&>div]:pr-3">
            <MachineSelector
                machines={props.machines}
                machineId={machineId}
                isLoading={props.isLoading}
                isDisabled={isFormDisabled}
                onChange={handleMachineChange}
            />
            {runnerSpawnError ? (
                <div className="px-3 py-2 text-xs text-red-600">
                    Runner last spawn error: {runnerSpawnError}
                </div>
            ) : null}
            <DirectorySection
                directory={directory}
                baseDirectory={hubSettingsQuery.data?.defaultSessionBaseDir}
                suggestions={suggestions}
                selectedIndex={selectedIndex}
                isDisabled={isFormDisabled}
                recentPaths={recentPaths}
                statusMessage={directoryStatusMessage}
                statusTone={directoryStatusTone}
                onDirectoryChange={handleDirectoryChange}
                onDirectoryFocus={handleDirectoryFocus}
                onDirectoryBlur={handleDirectoryBlur}
                onDirectoryKeyDown={handleDirectoryKeyDown}
                onSuggestionSelect={handleSuggestionSelect}
                onPathClick={handlePathClick}
                onChooseFolder={props.onChooseFolder ? handleChooseFolderClick : undefined}
            />
            {trimmedDirectory ? (
                <details className="px-3 py-2 text-xs" open={Boolean(storedFolderInstructions) || undefined}>
                    <summary className="cursor-pointer select-none font-medium text-[var(--app-hint)]">
                        {t('newSession.folderInstructions')}
                    </summary>
                    <textarea
                        aria-label={t('newSession.folderInstructions')}
                        value={folderInstructions ?? storedFolderInstructions}
                        onChange={(event) => setFolderInstructions(event.target.value)}
                        disabled={isFormDisabled}
                        rows={4}
                        className="mt-2 w-full resize-y rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] p-2 font-mono text-sm text-[var(--app-fg)] focus:outline-none focus:ring-2 focus:ring-[var(--app-link)] disabled:opacity-50"
                    />
                </details>
            ) : null}
            <SessionTypeSelector
                sessionType={sessionType}
                worktreeName={worktreeName}
                worktreeInputRef={worktreeInputRef}
                isDisabled={isFormDisabled}
                onSessionTypeChange={setSessionType}
                onWorktreeNameChange={setWorktreeName}
            />
            {agentAvailability.isLoading ? (
                <div className="px-3 py-2 text-xs text-[var(--app-hint)]">
                    {t('newSession.agentAvailabilityLoading')}
                </div>
            ) : agentAvailability.error ? (
                <div className="flex items-center justify-between gap-3 px-3 py-2 text-xs text-red-600">
                    <span>
                        {agentAvailability.upgradeRequired
                            ? t('newSession.runnerUpgradeRequired')
                            : t('newSession.agentAvailabilityFailed')}
                    </span>
                    <button type="button" className="underline" onClick={agentAvailability.refetch}>
                        {t('button.retry')}
                    </button>
                </div>
            ) : machineId && !claudeAvailable ? (
                <div className="px-3 py-2 text-xs text-red-600">
                    {t('newSession.noAvailableAgents')}
                </div>
            ) : null}
            <ClaudeImportActions
                selectedSession={selectedClaudeImportSession}
                isLoading={claudeImport.isLoading}
                isDisabled={isFormDisabled}
                error={claudeImport.error}
                onChooseHistory={() => {
                    setIsClaudeImportDialogOpen(true)
                    void claudeImport.refresh()
                }}
                onClear={() => setSelectedClaudeImportSessionId(null)}
            />
            <ModelSelector
                agent={AGENT}
                model={model}
                options={claudeModelOptions}
                isDisabled={isFormDisabled}
                onModelChange={(value) => {
                    editedModelRef.current = true
                    setModel(value)
                }}
            />
            <EffortField
                effort={effort}
                onEffortChange={setEffort}
                isDisabled={isFormDisabled}
                claudeOptions={claudeEffortOptions}
            />
            <PermissionField
                value={permissionMode}
                isDisabled={isFormDisabled}
                onChange={(mode) => {
                    editedPermissionRef.current = true
                    setPermissionMode(mode)
                }}
            />

            {(error ?? spawnError) ? (
                <div className="px-3 py-2 text-sm text-red-600">
                    {error ?? spawnError}
                </div>
            ) : null}

            <ActionButtons
                isPending={isCreating || isPending || isImportingClaudeSession}
                canCreate={canCreate}
                isDisabled={isFormDisabled}
                createLabel={createLabel}
                onCancel={props.onCancel}
                onCreate={handleCreate}
            />
            <ClaudeSessionImportDialog
                isOpen={isClaudeImportDialogOpen}
                onClose={() => setIsClaudeImportDialogOpen(false)}
                sessions={claudeImport.sessions}
                currentSessionId={selectedClaudeImportSessionId}
                currentWorkDirectory={trimmedDirectory}
                onConfirm={async (sessionIds) => {
                    if (sessionIds.length === 1) {
                        const session = claudeImport.sessions.find((candidate) => candidate.id === sessionIds[0])
                        if (session) {
                            handleSelectClaudeImportSession(session)
                            setIsClaudeImportDialogOpen(false)
                        }
                        return
                    }
                    await handleBulkImportClaudeSessions(sessionIds)
                }}
                isPending={isBulkImportingClaudeSessions}
                isLoading={claudeImport.isLoading}
            />
        </div>
    )
}
