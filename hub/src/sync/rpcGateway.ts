import { randomUUID } from 'node:crypto'
import type { AgentFlavor, PermissionMode } from '@hapi/protocol/types'
import { DEFAULT_RPC_TIMEOUT_MS, getSessionStopPreparationMethod, PERMISSION_REQUEST_NOT_FOUND_MESSAGE, RPC_METHODS, type SessionStopPreparationLease } from '@hapi/protocol/rpcMethods'
import {
    UsageQueryResultSchema,
    UsageQuerySettingsResponseSchema,
    type UsageQueryAgent,
    type UsageQueryAgentSettings,
    type UsageQueryResult,
    type UsageQuerySettingsResponse,
    type UsageQueryTemplate
} from '@hapi/protocol/usageQuery'
import {
    AgentAvailabilityResponseSchema,
    AgentQuotasResponseSchema
} from '@hapi/protocol/apiTypes'
import { ListLocalSessionsRpcResponseSchema } from '@hapi/protocol/localTranscript'
import type { ListLocalSessionsRpcResponse, LocalSessionFlavor } from '@hapi/protocol/localTranscript'
import type {
    AbortChunkedUploadResponse,
    ClaudeModelsResponse,
    AgentAvailabilityResponse,
    AgentQuotasResponse,
    CommandResponse,
    DeleteUploadResponse,
    DirectoryEntry,
    FileReadResponse,
    GeneratedImageResponse,
    InitChunkedUploadRequest,
    InitChunkedUploadResponse,
    ListDirectoryResponse,
    PathExistsResponse,
    SlashCommandsResponse,
    StatFilesResponse,
    UploadChunkResponse,
    UploadFileResponse,
    WorkspaceReadFileRequest,
    WorkspaceListDirectoryRequest,
    WorkspaceWriteFileRequest,
    WorkspaceWriteFileResponse,
    WorkspaceDeletePathRequest,
    WorkspaceDeletePathResponse,
    WorkspaceStatFilesRequest,
    WorkspaceGitStatusRequest,
    WorkspaceGitDiffNumstatRequest,
    WorkspaceGitDiffFileRequest,
    WorkspaceRipgrepRequest,
    ClaudeInstructionsResponse
} from '@hapi/protocol/apiTypes'
import type { Server } from 'socket.io'
import type { RpcRegistry } from '../socket/rpcRegistry'

const MODEL_LIST_RPC_TIMEOUT_MS = 120_000
const UPLOAD_CHUNK_RPC_TIMEOUT_MS = 60_000
/** SOF-98: the CLI gives Claude 10 s to stop a background task; a little more for the way there and back. */
const STOP_BACKGROUND_TASK_RPC_TIMEOUT_MS = 15_000
/** What the CLI answers to a stop of a background task when no Claude process is running. */
const CLAUDE_NOT_RUNNING_ERROR = 'Claude is not running'

export class RunnerStopRpcError extends Error {
    constructor(readonly timedOut: boolean, cause: unknown) {
        super('Runner stop acknowledgement was not received', { cause })
        this.name = 'RunnerStopRpcError'
    }
}

/**
 * tiann/hapi#916: thrown by {@link RpcGateway.rpcCall} when the target CLI is
 * unreachable (handler not registered or socket disconnected). Callers can
 * narrow on this to treat "CLI gone" as a benign condition (e.g. archive
 * still succeeds at the hub level) without swallowing real RPC errors like
 * timeouts or protocol failures.
 */
export class RpcTargetMissingError extends Error {
    readonly code: 'handler-not-registered' | 'socket-disconnected' | 'foreign-namespace'
    readonly method: string

    constructor(method: string, reason: 'handler-not-registered' | 'socket-disconnected' | 'foreign-namespace') {
        super(reason === 'handler-not-registered'
            ? `RPC handler not registered: ${method}`
            : reason === 'socket-disconnected'
                ? `RPC socket disconnected: ${method}`
                : `RPC handler registered from another namespace: ${method}`)
        this.name = 'RpcTargetMissingError'
        this.code = reason
        this.method = method
    }
}

/**
 * SOF-60 (upstream #2722): the CLI's socket took the RPC but never
 * acknowledged it within the deadline: a process that is alive and not
 * processing what it is sent. Distinct from {@link RpcTargetMissingError}:
 * there the hub knows up front that nobody can answer.
 */
export class RpcTimeoutError extends Error {
    readonly method: string
    readonly timeoutMs: number

    constructor(method: string, timeoutMs: number) {
        super(`RPC timed out after ${Math.round(timeoutMs / 1000)}s without an ack: ${method}`)
        this.name = 'RpcTimeoutError'
        this.method = method
        this.timeoutMs = timeoutMs
    }
}

/** socket.io rejects an `emitWithAck` that ran out of time with this plain error; it exports no class for it. */
function isAckTimeout(error: unknown): boolean {
    return error instanceof Error && error.message === 'operation has timed out'
}

/**
 * The CLI no longer has this permission request pending — most often because
 * it was already answered, or canceled on the agent side (e.g. Claude Code
 * sent a control_cancel_request for it) before this answer arrived.
 */
export class PermissionRequestNotFoundError extends Error {
    constructor(requestId: string) {
        super(`Permission request is no longer active: ${requestId}`)
        this.name = 'PermissionRequestNotFoundError'
    }
}

export class PermissionResponseRejectedError extends Error {}

function assertPermissionResponseAccepted(response: unknown, requestId: string): void {
    if (!response || typeof response !== 'object') return
    const error = (response as Record<string, unknown>).error
    if (error === PERMISSION_REQUEST_NOT_FOUND_MESSAGE) throw new PermissionRequestNotFoundError(requestId)
    if (typeof error === 'string') throw new PermissionResponseRejectedError(error)
}

export type RpcCommandResponse = CommandResponse
export type FileSearchOptions = {
    query: string
    limit: number
}
export type RpcReadFileResponse = FileReadResponse
export type RpcGeneratedImageResponse = GeneratedImageResponse
export type RpcUploadFileResponse = UploadFileResponse
export type RpcDeleteUploadResponse = DeleteUploadResponse
export type RpcDirectoryEntry = DirectoryEntry
export type RpcListDirectoryResponse = ListDirectoryResponse
export type RpcStatFilesResponse = StatFilesResponse
export type RpcPathExistsResponse = PathExistsResponse
export type RpcListClaudeModelsResponse = ClaudeModelsResponse
export type RpcUsageQuerySettingsResponse = UsageQuerySettingsResponse
export type RpcUsageQueryResult = UsageQueryResult

export class RpcGateway {
    constructor(
        private readonly io: Server,
        private readonly rpcRegistry: RpcRegistry
    ) {
    }

    async approvePermission(
        sessionId: string,
        requestId: string,
        mode?: PermissionMode,
        allowTools?: string[],
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort',
        answers?: Record<string, string[]> | Record<string, { answers: string[] }>
    ): Promise<void> {
        const response = await this.sessionRpc(sessionId, RPC_METHODS.Permission, {
            id: requestId,
            approved: true,
            mode,
            allowTools,
            decision,
            answers
        })
        assertPermissionResponseAccepted(response, requestId)
    }

    async denyPermission(
        sessionId: string,
        requestId: string,
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
    ): Promise<void> {
        const response = await this.sessionRpc(sessionId, RPC_METHODS.Permission, {
            id: requestId,
            approved: false,
            decision
        })
        assertPermissionResponseAccepted(response, requestId)
    }

    /**
     * `timeoutMs` bounds the wait for the CLI's acknowledgement (SOF-60). A
     * CLI that lets it pass is reported as {@link RpcTimeoutError}; any other
     * failure is thrown as it is.
     */
    async abortSession(sessionId: string, options?: { continueQueue?: boolean; timeoutMs?: number }): Promise<void> {
        const timeoutMs = options?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
        try {
            await this.sessionRpc(sessionId, RPC_METHODS.Abort, {
                reason: 'User aborted',
                // SOF-57: false keeps the CLI's queued messages waiting after the stop.
                continueQueue: options?.continueQueue !== false
            }, timeoutMs)
        } catch (error) {
            if (isAckTimeout(error)) throw new RpcTimeoutError(`${sessionId}:${RPC_METHODS.Abort}`, timeoutMs)
            throw error
        }
    }

    /**
     * SOF-98: the wait for the CLI is bounded (the CLI gives Claude 10 s); a
     * CLI that lets it pass is reported as {@link RpcTimeoutError}.
     * `notRunning`: no Claude process is there to own the task any more.
     */
    async stopBackgroundTask(
        sessionId: string,
        taskId: string,
        timeoutMs: number = STOP_BACKGROUND_TASK_RPC_TIMEOUT_MS
    ): Promise<{ stopped: boolean; error?: string; notRunning?: boolean }> {
        let response: { stopped?: unknown; error?: unknown; notRunning?: unknown } | null
        try {
            response = await this.sessionRpc(sessionId, RPC_METHODS.StopBackgroundTask, { taskId }, timeoutMs) as typeof response
        } catch (error) {
            if (isAckTimeout(error)) throw new RpcTimeoutError(`${sessionId}:${RPC_METHODS.StopBackgroundTask}`, timeoutMs)
            throw error
        }
        const error = typeof response?.error === 'string' ? response.error : undefined
        return {
            stopped: response?.stopped === true,
            ...(error !== undefined ? { error } : {}),
            // Older CLIs only say it in words.
            ...(response?.notRunning === true || error === CLAUDE_NOT_RUNNING_ERROR ? { notRunning: true } : {})
        }
    }

    async switchSession(sessionId: string, to: 'remote' | 'local'): Promise<void> {
        await this.sessionRpc(sessionId, RPC_METHODS.Switch, { to })
    }

    async requestSessionConfig(
        sessionId: string,
        config: {
            permissionMode?: PermissionMode
            model?: { provider: string; modelId: string } | string | null
            modelReasoningEffort?: string | null
            effort?: string | null
            serviceTier?: string | null
        }
    ): Promise<unknown> {
        return await this.sessionRpc(sessionId, RPC_METHODS.SetSessionConfig, config)
    }

    async killSession(sessionId: string, options: {
        prepareOnly?: boolean; expectedMachineId?: string; expectedPid?: number; expectedProcessStartMarker?: string; preparationLease?: SessionStopPreparationLease
    } = {}): Promise<{ pid?: number; machineId?: string; processStartMarker?: string; preparationLease?: SessionStopPreparationLease }> {
        let method: string = RPC_METHODS.KillSession
        if (options.prepareOnly) {
            if (!options.expectedMachineId || !options.expectedPid || !options.expectedProcessStartMarker) {
                throw new Error('Process shutdown preparation requires machine and process generation')
            }
            method = getSessionStopPreparationMethod(options.expectedMachineId, options.expectedPid)
        }
        const result = await this.sessionRpc(sessionId, method, options)
        if (result && typeof result === 'object' && ('error' in result || ('success' in result && result.success === false))) {
            throw new Error(typeof (result as { error?: unknown }).error === 'string'
                ? (result as { error: string }).error : 'Session shutdown was not confirmed')
        }
        if (!result || typeof result !== 'object') return {}
        const pid = (result as { pid?: unknown }).pid
        const processStartMarker = (result as { processStartMarker?: unknown }).processStartMarker
        const preparationLease = (result as { preparationLease?: SessionStopPreparationLease }).preparationLease
        const machineId = (result as { machineId?: unknown }).machineId
        return {
            ...(typeof pid === 'number' ? { pid } : {}),
            ...(typeof processStartMarker === 'string' ? { processStartMarker } : {}),
            ...(preparationLease ? { preparationLease } : {}),
            ...(typeof machineId === 'string' ? { machineId } : {}),
        }
    }

    /**
     * Have the machine's Runner stop a session's process. `opts.namespace` is
     * the namespace the caller is acting for: the request is sent only to a
     * Runner socket that authenticated for that namespace (SOF-60).
     */
    async stopRunnerSession(
        machineId: string,
        sessionId: string,
        opts?: { processStartMarker?: string; timeoutMs?: number; namespace?: string }
    ): Promise<'stopped' | 'already_gone' | 'still_alive' | 'unknown'> {
        const timeoutMs = opts?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
        const started = performance.now()
        let result: unknown
        try {
            result = await this.machineRpc(machineId, RPC_METHODS.StopSession, {
                sessionId,
                ...(opts?.processStartMarker ? { processStartMarker: opts.processStartMarker } : {}),
            }, timeoutMs, opts?.namespace)
        } catch (error) {
            if (error instanceof RpcTargetMissingError) throw error
            // Ack timeout does not cancel the remote stop. Preserve uncertainty
            // instead of claiming that the process is definitely still alive.
            throw new RunnerStopRpcError(performance.now() - started >= timeoutMs, error)
        }
        const status = result && typeof result === 'object' ? (result as { status?: unknown }).status : undefined
        if (status === 'stopped' || status === 'already_gone' || status === 'still_alive' || status === 'unknown') return status
        throw new Error('Unexpected stop-session response')
    }

    async handoffSessionToLocal(sessionId: string): Promise<void> {
        await this.sessionRpc(sessionId, RPC_METHODS.HandoffLocal, {})
    }

    async spawnSession(
        machineId: string,
        directory: string,
        agent: AgentFlavor = 'claude',
        model?: string,
        modelReasoningEffort?: string,
        yolo?: boolean,
        sessionType?: 'simple' | 'worktree',
        worktreeName?: string,
        resumeSessionId?: string,
        effort?: string,
        permissionMode?: PermissionMode,
        serviceTier?: string,
        existingSessionId?: string,
        startingMode?: 'remote' | 'pty',
        // Hub session id for this spawn (preallocated stub or reopen). Runner
        // stamps `--existing-session-id` or `--hapi-session-id` by flavor; the
        // latter is adopt-stub (create/getOrCreate with id), not reopen.
        forkSession?: boolean,
        /** Fresh machine-spawn stub — distinct from reopen existingSessionId. */
        reservedSessionId?: string,
        /** Claude: resume the spawned child truncated to this entry uuid. */
        resumeSessionAt?: string
    ): Promise<
        | { type: 'success'; sessionId: string }
        | {
            type: 'error'
            message: string
            code?: 'agent_unavailable' | 'outside_workspace_roots'
            agent?: AgentFlavor
            /** Explicit false = no OS child; stub safe to delete (#1911 B3). */
            childStarted?: boolean
        }
    > {
        try {
            const result = await this.machineRpc(
                machineId,
                RPC_METHODS.SpawnHappySession,
                {
                    type: 'spawn-in-directory',
                    directory,
                    agent,
                    model,
                    modelReasoningEffort,
                    yolo,
                    sessionType,
                    worktreeName,
                    resumeSessionId,
                    effort,
                    permissionMode,
                    serviceTier,
                    existingSessionId,
                    reservedSessionId,
                    // Local HTTP / tracking may still read sessionId; prefer
                    // reserved stub id, then reopen id.
                    sessionId: reservedSessionId ?? existingSessionId,
                    startingMode,
                    forkSession: forkSession === true,
                    resumeSessionAt
                },
                DEFAULT_RPC_TIMEOUT_MS
            )
            if (result && typeof result === 'object') {
                const obj = result as Record<string, unknown>
                if (obj.type === 'success' && typeof obj.sessionId === 'string') {
                    return { type: 'success', sessionId: obj.sessionId }
                }
                if (obj.type === 'error' && typeof obj.errorMessage === 'string') {
                    const code = obj.code === 'agent_unavailable' || obj.code === 'outside_workspace_roots'
                        ? obj.code
                        : undefined
                    const unavailableAgent = typeof obj.agent === 'string' ? obj.agent as AgentFlavor : undefined
                    const childStarted = obj.childStarted === false ? false : undefined
                    return {
                        type: 'error',
                        message: obj.errorMessage,
                        ...(code ? { code } : {}),
                        ...(unavailableAgent ? { agent: unavailableAgent } : {}),
                        ...(childStarted === false ? { childStarted: false } : {}),
                    }
                }
                if (obj.type === 'requestToApproveDirectoryCreation' && typeof obj.directory === 'string') {
                    return {
                        type: 'error',
                        message: `Directory creation requires approval: ${obj.directory}`,
                        childStarted: false,
                    }
                }
                if (typeof obj.error === 'string') {
                    return { type: 'error', message: obj.error }
                }
                if (obj.type !== 'success' && typeof obj.message === 'string') {
                    return { type: 'error', message: obj.message }
                }
            }
            const details = typeof result === 'string'
                ? result
                : (() => {
                    try {
                        return JSON.stringify(result)
                    } catch {
                        return String(result)
                    }
                })()
            return { type: 'error', message: `Unexpected spawn result: ${details}` }
        } catch (error) {
            // Ambiguous: the machine RPC may have started a child before failing.
            // Do not claim childStarted: false — hub keeps the stub.
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }
    }

    async deleteMachineDirectory(machineId: string, path: string): Promise<{ success: boolean; error?: string }> {
        const result = await this.machineRpc(machineId, RPC_METHODS.DeleteMachineDirectory, { path }) as { success?: unknown; error?: unknown } | null
        if (!result || typeof result !== 'object' || typeof result.success !== 'boolean') {
            return { success: false, error: 'Unexpected delete-directory result' }
        }
        return result.success
            ? { success: true }
            : { success: false, error: typeof result.error === 'string' ? result.error : 'Failed to delete directory' }
    }

    async readClaudeInstructions(machineId: string): Promise<ClaudeInstructionsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ReadClaudeInstructions, {}) as ClaudeInstructionsResponse | null
        if (!result || typeof result !== 'object' || typeof result.success !== 'boolean') {
            return { success: false, error: 'Unexpected read-claude-instructions result' }
        }
        return result
    }

    async listMachineDirectory(machineId: string, path: string, includeHidden?: boolean): Promise<RpcListDirectoryResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ListMachineDirectory, { path, includeHidden }) as RpcListDirectoryResponse | unknown
        if (!result || typeof result !== 'object') {
            return { success: false, error: 'Unexpected list-directory result' }
        }
        return result as RpcListDirectoryResponse
    }

    async getAgentAvailability(machineId: string): Promise<AgentAvailabilityResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.AgentAvailability, {})
        return AgentAvailabilityResponseSchema.parse(result)
    }

    async getUsageQuerySettings(machineId: string, agent: UsageQueryAgent): Promise<RpcUsageQuerySettingsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.UsageQueryGetSettings, { agent })
        return UsageQuerySettingsResponseSchema.parse(result)
    }

    async saveUsageQuerySettings(
        machineId: string,
        agent: UsageQueryAgent,
        settings: UsageQueryAgentSettings
    ): Promise<RpcUsageQuerySettingsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.UsageQuerySaveSettings, {
            agent,
            ...settings
        })
        return UsageQuerySettingsResponseSchema.parse(result)
    }

    async testUsageQueryTemplate(
        machineId: string,
        agent: UsageQueryAgent,
        template: UsageQueryTemplate
    ): Promise<RpcUsageQueryResult> {
        const result = await this.machineRpc(machineId, RPC_METHODS.UsageQueryTest, { agent, template })
        return UsageQueryResultSchema.parse(result)
    }

    async queryUsage(
        machineId: string,
        agent: UsageQueryAgent,
        force = false
    ): Promise<RpcUsageQueryResult> {
        const result = await this.machineRpc(machineId, RPC_METHODS.UsageQuery, { agent, force })
        return UsageQueryResultSchema.parse(result)
    }

    async getAgentQuotas(machineId: string, options?: { refresh?: boolean }): Promise<AgentQuotasResponse> {
        const params = options?.refresh ? { refresh: true } : {}
        const result = await this.machineRpc(machineId, RPC_METHODS.AgentQuotas, params, 20_000)
        return AgentQuotasResponseSchema.parse(result)
    }

    async checkPathsExist(machineId: string, paths: string[]): Promise<PathExistsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.PathExists, { paths }) as RpcPathExistsResponse | unknown
        if (!result || typeof result !== 'object') {
            throw new Error('Unexpected path-exists result')
        }

        const existsValue = (result as RpcPathExistsResponse).exists
        if (!existsValue || typeof existsValue !== 'object') {
            throw new Error('Unexpected path-exists result')
        }

        const exists: Record<string, boolean> = {}
        for (const [key, value] of Object.entries(existsValue)) {
            exists[key] = value === true
        }
        const outsideWorkspaceRoots = Array.isArray((result as RpcPathExistsResponse).outsideWorkspaceRoots)
            ? (result as RpcPathExistsResponse).outsideWorkspaceRoots?.filter((path): path is string => typeof path === 'string')
            : undefined
        return {
            exists,
            ...(outsideWorkspaceRoots?.length ? { outsideWorkspaceRoots } : {}),
        }
    }

    async stopRunner(machineId: string): Promise<void> {
        await this.machineRpc(machineId, RPC_METHODS.StopRunner, {})
    }

    async getGitStatus(sessionId: string, cwd?: string): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.GitStatus, { cwd }) as RpcCommandResponse
    }

    async getGitDiffNumstat(sessionId: string, options: { cwd?: string; staged?: boolean }): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.GitDiffNumstat, options) as RpcCommandResponse
    }

    async getGitDiffFile(sessionId: string, options: { cwd?: string; filePath: string; staged?: boolean }): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.GitDiffFile, options) as RpcCommandResponse
    }

    async readSessionFile(sessionId: string, path: string, options?: { maxBytes?: number }): Promise<RpcReadFileResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ReadFile, { path, ...options }) as RpcReadFileResponse
    }

    async readGeneratedImage(sessionId: string, imageId: string): Promise<RpcGeneratedImageResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ReadGeneratedImage, { id: imageId }) as RpcGeneratedImageResponse
    }

    async listDirectory(sessionId: string, path: string): Promise<RpcListDirectoryResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListDirectory, { path }) as RpcListDirectoryResponse
    }

    async statFiles(sessionId: string, paths: string[], signal?: AbortSignal): Promise<RpcStatFilesResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.StatFiles, { paths }, DEFAULT_RPC_TIMEOUT_MS, signal) as RpcStatFilesResponse
    }

    async uploadFile(sessionId: string, filename: string, content: string, mimeType: string): Promise<RpcUploadFileResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.UploadFile, { sessionId, filename, content, mimeType }) as RpcUploadFileResponse
    }

    async initChunkedUpload(sessionId: string, request: InitChunkedUploadRequest): Promise<InitChunkedUploadResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.UploadInit, { sessionId, ...request }) as InitChunkedUploadResponse
    }

    async uploadFileChunk(sessionId: string, uploadId: string, index: number, content: string): Promise<UploadChunkResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.UploadChunk,
            { sessionId, uploadId, index, content },
            UPLOAD_CHUNK_RPC_TIMEOUT_MS
        ) as UploadChunkResponse
    }

    async finalizeChunkedUpload(sessionId: string, uploadId: string): Promise<RpcUploadFileResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.UploadFinalize,
            { sessionId, uploadId },
            UPLOAD_CHUNK_RPC_TIMEOUT_MS
        ) as RpcUploadFileResponse
    }

    async abortChunkedUpload(sessionId: string, uploadId: string): Promise<AbortChunkedUploadResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.UploadAbort, { sessionId, uploadId }) as AbortChunkedUploadResponse
    }

    async deleteUploadFile(sessionId: string, path: string): Promise<RpcDeleteUploadResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.DeleteUpload, { sessionId, path }) as RpcDeleteUploadResponse
    }

    async readWorkspaceFile(machineId: string, request: WorkspaceReadFileRequest): Promise<RpcReadFileResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceReadFile, request) as RpcReadFileResponse
    }

    async listWorkspaceDirectory(machineId: string, request: WorkspaceListDirectoryRequest): Promise<RpcListDirectoryResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceListDirectory, request) as RpcListDirectoryResponse
    }

    async statWorkspaceFiles(machineId: string, request: WorkspaceStatFilesRequest, signal?: AbortSignal): Promise<RpcStatFilesResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceStatFiles, request, DEFAULT_RPC_TIMEOUT_MS, undefined, signal) as RpcStatFilesResponse
    }

    async writeWorkspaceFile(machineId: string, request: WorkspaceWriteFileRequest): Promise<WorkspaceWriteFileResponse> {
        return await this.machineRpc(
            machineId,
            RPC_METHODS.WorkspaceWriteFile,
            request,
            UPLOAD_CHUNK_RPC_TIMEOUT_MS
        ) as WorkspaceWriteFileResponse
    }

    async deleteWorkspacePath(machineId: string, request: WorkspaceDeletePathRequest): Promise<WorkspaceDeletePathResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceDeletePath, request) as WorkspaceDeletePathResponse
    }

    async getWorkspaceGitStatus(machineId: string, request: WorkspaceGitStatusRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceGitStatus, request) as RpcCommandResponse
    }

    async getWorkspaceGitDiffNumstat(machineId: string, request: WorkspaceGitDiffNumstatRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceGitDiffNumstat, request) as RpcCommandResponse
    }

    async getWorkspaceGitDiffFile(machineId: string, request: WorkspaceGitDiffFileRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceGitDiffFile, request) as RpcCommandResponse
    }

    async runRipgrep(sessionId: string, args: string[], cwd?: string, fileSearch?: FileSearchOptions, signal?: AbortSignal): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.Ripgrep, { args, cwd, fileSearch }, DEFAULT_RPC_TIMEOUT_MS, signal) as RpcCommandResponse
    }

    async runWorkspaceRipgrep(machineId: string, request: WorkspaceRipgrepRequest, signal?: AbortSignal): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceRipgrep, request, DEFAULT_RPC_TIMEOUT_MS, undefined, signal) as RpcCommandResponse
    }

    async listSlashCommands(sessionId: string, agent: string): Promise<SlashCommandsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListSlashCommands, { agent }) as SlashCommandsResponse
    }

    async listSkills(sessionId: string, flavor?: string): Promise<{
        success: boolean
        skills?: Array<{ name: string; description?: string }>
        error?: string
    }> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListSkills, { flavor }) as {
            success: boolean
            skills?: Array<{ name: string; description?: string }>
            error?: string
        }
    }

    async listLocalSessionsForMachine(machineId: string, params: {
        flavor: LocalSessionFlavor
        cwd?: string | null
        sessionIds?: string[] | null
    }): Promise<ListLocalSessionsRpcResponse> {
        const result = await this.machineRpc(
            machineId,
            RPC_METHODS.ListLocalSessions,
            { flavor: params.flavor, cwd: params.cwd ?? null, sessionIds: params.sessionIds ?? undefined },
            MODEL_LIST_RPC_TIMEOUT_MS
        )
        return ListLocalSessionsRpcResponseSchema.parse(result)
    }

    /**
     * Ask the CLI to deliver one queued message into the active Pi turn
     * (Pi native steer). Only the pi flavor registers this handler.
     */
    async steerQueuedMessage(
        sessionId: string,
        localId: string,
        options?: { automatic?: boolean; immediate?: boolean }
    ): Promise<{ steered: boolean; error?: string }> {
        return await this.sessionRpc(sessionId, RPC_METHODS.SteerQueuedMessage, { localId, ...options }) as {
            steered: boolean
            error?: string
        }
    }

    async forkConversation(
        sessionId: string,
        params: { messageLocalId?: string; lastTurnId?: string }
    ): Promise<import('@hapi/protocol/apiTypes').ForkConversationRpcResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.ForkConversation,
            params,
            120_000
        ) as import('@hapi/protocol/apiTypes').ForkConversationRpcResponse
    }

    async rewindConversation(
        sessionId: string,
        params: { messageLocalId: string; discardedThroughSeq?: number }
    ): Promise<import('@hapi/protocol/apiTypes').RewindConversationRpcResult> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.RewindConversation,
            params,
            120_000
        ) as import('@hapi/protocol/apiTypes').RewindConversationRpcResult
    }

    async listClaudeModelsForMachine(machineId: string): Promise<RpcListClaudeModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListClaudeModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListClaudeModelsResponse
    }

    private async sessionRpc(
        sessionId: string,
        method: string,
        params: unknown,
        timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
        signal?: AbortSignal
    ): Promise<unknown> {
        return await this.rpcCall(`${sessionId}:${method}`, params, timeoutMs, undefined, signal)
    }

    private async machineRpc(
        machineId: string,
        method: string,
        params: unknown,
        timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
        namespace?: string,
        signal?: AbortSignal
    ): Promise<unknown> {
        return await this.rpcCall(`${machineId}:${method}`, params, timeoutMs, namespace, signal)
    }

    private async rpcCall(
        method: string,
        params: unknown,
        timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
        namespace?: string,
        signal?: AbortSignal
    ): Promise<unknown> {
        const socketId = this.rpcRegistry.getSocketIdForMethod(method)
        if (!socketId) {
            throw new RpcTargetMissingError(method, 'handler-not-registered')
        }

        const socket = this.io.of('/cli').sockets.get(socketId)
        if (!socket) {
            throw new RpcTargetMissingError(method, 'socket-disconnected')
        }
        // A machine's methods are registered by whichever socket says so. For a call that
        // names the namespace it is for, a socket of another namespace is not that machine's Runner.
        if (namespace !== undefined && socket.data.namespace !== namespace) {
            throw new RpcTargetMissingError(method, 'foreign-namespace')
        }

        if (signal?.aborted) {
            throw createAbortError()
        }

        const requestId = signal ? randomUUID() : undefined
        const responsePromise = socket.timeout(timeoutMs).emitWithAck('rpc-request', {
            method,
            params: JSON.stringify(params),
            ...(requestId ? { requestId } : {})
        }) as Promise<unknown>

        const response = requestId && signal
            ? await new Promise<unknown>((resolve, reject) => {
                let settled = false
                const cleanup = () => signal.removeEventListener('abort', onAbort)
                const onAbort = () => {
                    if (settled) return
                    settled = true
                    socket.emit('rpc-cancel', { requestId })
                    cleanup()
                    reject(createAbortError())
                }

                signal.addEventListener('abort', onAbort, { once: true })
                responsePromise.then((value) => {
                    if (settled) return
                    settled = true
                    cleanup()
                    resolve(value)
                }, (error: unknown) => {
                    if (settled) return
                    settled = true
                    cleanup()
                    reject(error)
                })

                if (signal.aborted) onAbort()
            })
            : await responsePromise

        if (typeof response !== 'string') {
            return response
        }

        try {
            return JSON.parse(response) as unknown
        } catch {
            return response
        }
    }
}

function createAbortError(): Error {
    const error = new Error('Request aborted')
    error.name = 'AbortError'
    return error
}
