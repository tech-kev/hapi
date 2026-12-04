import { describe, expect, it, mock } from 'bun:test'
import { Hono } from 'hono'
import type { Machine, SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createMachinesRoutes } from './machines'
import { RpcTargetMissingError } from '../../sync/rpcGateway'
import { DEFAULT_USAGE_QUERY_TEMPLATE, MACHINE_CAPABILITIES, RPC_TARGET_MISSING_ERROR_CODE } from '@hapi/protocol'

function createMachine(overrides?: Partial<Machine>): Machine {
    return {
        id: 'machine-1',
        namespace: 'default',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: {
            host: 'localhost',
            platform: 'darwin',
            happyCliVersion: '1.0.0',
            capabilities: [MACHINE_CAPABILITIES.AgentAvailability]
        },
        metadataVersion: 1,
        runnerState: null,
        runnerStateVersion: 1,
        ...overrides
    }
}

describe('machines routes', () => {
    describe('usage query routes', () => {
        function createUsageApp(engine: Partial<SyncEngine>, namespace = 'default', machineNamespace = namespace) {
            const usageMachine = createMachine({
                namespace: machineNamespace,
                metadata: {
                    ...createMachine().metadata!,
                    capabilities: [MACHINE_CAPABILITIES.AgentAvailability, MACHINE_CAPABILITIES.UsageQuery]
                }
            })
            const usageEngine = { ...engine, getMachine: () => usageMachine }
            const app = new Hono<WebAppEnv>()
            app.use('*', async (c, next) => {
                c.set('namespace', namespace)
                await next()
            })
            app.route('/api', createMachinesRoutes(() => usageEngine as unknown as SyncEngine))
            return app
        }

        it('forwards settings, test, and cached query requests to the machine engine', async () => {
            const machine = createMachine()
            const calls: string[] = []
            const settings = {
                agent: 'claude' as const,
                enabled: true,
                templateId: DEFAULT_USAGE_QUERY_TEMPLATE.id,
                template: DEFAULT_USAGE_QUERY_TEMPLATE,
                credentials: {
                    baseUrl: { configured: true, source: 'config' as const },
                    apiKey: { configured: true, source: 'config' as const }
                }
            }
            const result = {
                agent: 'claude' as const,
                templateId: DEFAULT_USAGE_QUERY_TEMPLATE.id,
                status: 'success' as const,
                fiveHour: { usedPercent: 30, resetsAt: 1_780_000_000_000 },
                sevenDay: { usedPercent: 12, resetsAt: 1_780_100_000_000 },
                queriedAt: 1_780_000_000_000,
                stale: false
            }
            const app = createUsageApp({
                getMachine: () => machine,
                getUsageQuerySettings: async () => { calls.push('settings'); return settings },
                saveUsageQuerySettings: async () => { calls.push('save'); return settings },
                testUsageQueryTemplate: async () => { calls.push('test'); return result },
                queryUsage: async (_machineId: string, _agent: 'claude', force?: boolean) => { calls.push(force ? 'force' : 'query'); return result }
            } as Partial<SyncEngine>)

            const settingsResponse = await app.request('/api/machines/machine-1/usage-query/settings?agent=claude')
            expect(settingsResponse.status).toBe(200)
            expect(await settingsResponse.json()).toEqual(settings)

            const saveResponse = await app.request('/api/machines/machine-1/usage-query/settings', {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ agent: 'claude', enabled: true, templateId: DEFAULT_USAGE_QUERY_TEMPLATE.id, template: DEFAULT_USAGE_QUERY_TEMPLATE })
            })
            expect(saveResponse.status).toBe(200)

            const testResponse = await app.request('/api/machines/machine-1/usage-query/test', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ agent: 'claude', template: DEFAULT_USAGE_QUERY_TEMPLATE })
            })
            expect(testResponse.status).toBe(200)
            expect(await testResponse.json()).toEqual(result)

            const queryResponse = await app.request('/api/machines/machine-1/usage-query/query', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ agent: 'claude', force: true })
            })
            expect(queryResponse.status).toBe(200)
            expect(await queryResponse.json()).toEqual(result)
            expect(calls).toEqual(['settings', 'save', 'test', 'force'])
        })

        it('rejects invalid agents and preserves namespace machine isolation', async () => {
            const machine = createMachine()
            const app = createUsageApp({ getMachine: () => machine } as Partial<SyncEngine>)
            const invalid = await app.request('/api/machines/machine-1/usage-query/settings?agent=gemini')
            expect(invalid.status).toBe(400)

            const deniedApp = createUsageApp({ getMachine: () => machine } as Partial<SyncEngine>, 'other', 'default')
            const denied = await deniedApp.request('/api/machines/machine-1/usage-query/settings?agent=claude')
            expect(denied.status).toBe(403)
        })

        it('rejects mismatched save template IDs at the HTTP boundary', async () => {
            const machine = createMachine()
            let saveCalls = 0
            const app = createUsageApp({
                getMachine: () => machine,
                saveUsageQuerySettings: async () => {
                    saveCalls += 1
                    return null as never
                }
            } as Partial<SyncEngine>)
            const response = await app.request('/api/machines/machine-1/usage-query/settings', {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    agent: 'claude',
                    enabled: true,
                    templateId: 'different-template',
                    template: DEFAULT_USAGE_QUERY_TEMPLATE
                })
            })
            expect(response.status).toBe(400)
            expect(saveCalls).toBe(0)
        })

        it('returns RPC target missing as a retryable 503', async () => {
            const machine = createMachine()
            const app = createUsageApp({
                getMachine: () => machine,
                getUsageQuerySettings: async () => { throw new RpcTargetMissingError('machine-1:usage-query-get-settings', 'handler-not-registered') }
            } as Partial<SyncEngine>)
            const response = await app.request('/api/machines/machine-1/usage-query/settings?agent=codex')
            expect(response.status).toBe(503)
            expect(await response.json()).toMatchObject({ code: 'rpc_target_missing' })
        })

        it('returns a runner-upgrade response when the usage RPC capability is absent', async () => {
            const machine = createMachine()
            const app = new Hono<WebAppEnv>()
            app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
            app.route('/api', createMachinesRoutes(() => ({
                getMachine: () => machine
            } as unknown as SyncEngine)))
            const response = await app.request('/api/machines/machine-1/usage-query/settings?agent=claude')
            expect(response.status).toBe(409)
            expect(await response.json()).toEqual({
                error: 'This runner must be upgraded before querying agent quota',
                code: 'runner_upgrade_required'
            })
        })
    })

    it('blocks spawn and availability inspection when the runner needs an upgrade', async () => {
        const machine = createMachine({
            metadata: {
                host: 'localhost',
                platform: 'darwin',
                happyCliVersion: '0.9.0',
                capabilities: []
            }
        })
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: () => { throw new Error('must not spawn') },
            getAgentAvailability: () => { throw new Error('must not inspect') },
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const spawn = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/project', agent: 'claude' })
        })
        expect(spawn.status).toBe(200)
        expect(await spawn.json()).toEqual({
            type: 'error',
            message: 'This runner must be upgraded before creating sessions',
            code: 'runner_upgrade_required'
        })

        const availability = await app.request('/api/machines/machine-1/agent-availability')
        expect(availability.status).toBe(409)
        expect(await availability.json()).toEqual({
            error: 'This runner must be upgraded before creating sessions',
            code: 'runner_upgrade_required'
        })
    })

    it('returns Agent availability and complete path boundary results', async () => {
        const machine = createMachine()
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            getAgentAvailability: async () => ({
                agents: [
                    { agent: 'claude' as const, available: false, reason: 'not_found' as const },
                    { agent: 'codex' as const, available: true }
                ]
            }),
            checkPathsExist: async () => ({
                exists: { '/workspace': true, '/outside': false },
                outsideWorkspaceRoots: ['/outside']
            })
        } as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const availability = await app.request('/api/machines/machine-1/agent-availability')
        expect(availability.status).toBe(200)
        expect(await availability.json()).toEqual({
            agents: [
                { agent: 'claude', available: false, reason: 'not_found' },
                { agent: 'codex', available: true }
            ]
        })

        const paths = await app.request('/api/machines/machine-1/paths/exists', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ paths: ['/workspace', '/outside'] })
        })
        expect(paths.status).toBe(200)
        expect(await paths.json()).toEqual({
            exists: { '/workspace': true, '/outside': false },
            outsideWorkspaceRoots: ['/outside']
        })
    })

    it('applies hub peerSpawnDefaults when agent and permissionMode are omitted', async () => {
        const machine = createMachine()
        let capturedAgent: string | undefined
        let capturedPermissionMode: string | undefined
        let capturedModel: string | undefined
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (
                _machineId: string,
                _directory: string,
                agent?: string,
                model?: string,
                _modelReasoningEffort?: string,
                _yolo?: boolean,
                _sessionType?: string,
                _worktreeName?: string,
                _resumeSessionId?: string,
                _effort?: string,
                permissionMode?: string
            ) => {
                capturedAgent = agent
                capturedModel = model
                capturedPermissionMode = permissionMode
                return { type: 'success' as const, sessionId: 'session-1' }
            }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => ({
                agent: 'claude',
                permissionMode: 'yolo',
                models: { claude: 'sonnet[1m]' }
            })
        }))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/project' })
        })

        expect(response.status).toBe(200)
        expect(capturedAgent).toBe('claude')
        expect(capturedPermissionMode).toBe('bypassPermissions')
        expect(capturedModel).toBe('sonnet[1m]')
    })

    it('preserves explicit yolo boolean when permissionMode is omitted', async () => {
        const machine = createMachine()
        let capturedYolo: boolean | undefined
        let capturedPermissionMode: string | undefined
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (
                _machineId: string,
                _directory: string,
                _agent?: string,
                _model?: string,
                _modelReasoningEffort?: string,
                yolo?: boolean,
                _sessionType?: string,
                _worktreeName?: string,
                _resumeSessionId?: string,
                _effort?: string,
                permissionMode?: string
            ) => {
                capturedYolo = yolo
                capturedPermissionMode = permissionMode
                return { type: 'success' as const, sessionId: 'session-1' }
            }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => ({
                agent: 'claude',
                permissionMode: 'yolo',
                models: { claude: 'sonnet' }
            })
        }))

        for (const yolo of [false, true] as const) {
            const response = await app.request('/api/machines/machine-1/spawn', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    directory: '/tmp/project',
                    agent: 'claude',
                    yolo
                })
            })
            expect(response.status).toBe(200)
            expect(capturedYolo).toBe(yolo)
            expect(capturedPermissionMode).toBeUndefined()
        }
    })


    it('rejects incompatible explicit permissionMode for the resolved agent', async () => {
        const machine = createMachine()
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: () => { throw new Error('must not spawn') }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => ({
                agent: 'claude',
                permissionMode: 'yolo',
                models: { claude: 'sonnet' }
            })
        }))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                directory: '/tmp/project',
                agent: 'claude',
                permissionMode: 'read-only'
            })
        })
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({ code: 'invalid_permission_mode' })
    })


    it('returns 500 when hub spawn defaults cannot be loaded', async () => {
        const machine = createMachine()
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: () => { throw new Error('must not spawn') }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine, {
            getPeerSpawnDefaults: () => {
                throw new Error('settings unreadable')
            }
        }))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/project' })
        })
        expect(response.status).toBe(500)
        expect(await response.json()).toMatchObject({
            code: 'hub_spawn_defaults_unavailable'
        })
    })

    it('returns Claude models for an online machine', async () => {
        const machine = createMachine()
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            listClaudeModelsForMachine: async () => ({
                success: true,
                availableModels: [
                    { value: 'opus', displayName: 'Opus 5.5', effortLevels: ['low'] }
                ]
            })
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const response = await app.request('/api/machines/machine-1/claude-models')

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
            success: true,
            availableModels: [
                { value: 'opus', displayName: 'Opus 5.5', effortLevels: ['low'] }
            ]
        })
    })

    it('returns a stable code when a runner predates Claude model discovery', async () => {
        const machine = createMachine()
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            listClaudeModelsForMachine: async () => {
                throw new RpcTargetMissingError('machine-1:listClaudeModels', 'handler-not-registered')
            }
        } as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const response = await app.request('/api/machines/machine-1/claude-models')

        expect(response.status).toBe(503)
        expect(await response.json()).toMatchObject({ success: false, code: RPC_TARGET_MISSING_ERROR_CODE })
    })

    it('forwards startingMode "pty" to SyncEngine.spawnSession in the startingMode slot', async () => {
        const machine = createMachine()
        let captured: unknown[] | null = null
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession: async (...args: unknown[]) => {
                captured = args
                return { type: 'success', sessionId: 's-1' }
            }
        } as unknown as Partial<SyncEngine>

        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', 'default')
            await next()
        })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        const response = await app.request('/api/machines/machine-1/spawn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ directory: '/tmp/x', startingMode: 'pty' })
        })

        expect(response.status).toBe(200)
        expect(captured).not.toBeNull()
        // startingMode follows existingSessionId.
        expect(captured![13]).toBe('pty')
        expect(captured![12]).toBeUndefined()
    })

    describe('spawn group leader', () => {
        async function spawnWithParent(
            sessions: Record<string, { namespace: string; groupLeaderId?: string }>,
            parentSessionId?: string
        ): Promise<unknown> {
            const machine = createMachine()
            let captured: unknown[] | null = null
            const engine = {
                getMachine: () => machine,
                getMachineByNamespace: () => machine,
                getSessionByNamespace: (id: string, namespace: string) => {
                    const row = sessions[id]
                    return row && row.namespace === namespace
                        ? { id, namespace, metadata: { groupLeaderId: row.groupLeaderId } }
                        : undefined
                },
                spawnSession: async (...args: unknown[]) => {
                    captured = args
                    return { type: 'success', sessionId: 's-1' }
                }
            } as unknown as Partial<SyncEngine>
            const app = new Hono<WebAppEnv>()
            app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
            app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

            const response = await app.request('/api/machines/machine-1/spawn', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ directory: '/tmp/x', ...(parentSessionId ? { parentSessionId } : {}) })
            })
            expect(response.status).toBe(200)
            // groupLeaderId is the last positional argument, after resumeSessionAt.
            return captured![16]
        }

        it('makes an ungrouped parent the leader', async () => {
            expect(await spawnWithParent({ leader: { namespace: 'default' } }, 'leader')).toBe('leader')
        })

        it('keeps groups two levels: a member spawn joins the member\'s group', async () => {
            expect(await spawnWithParent({
                leader: { namespace: 'default' },
                member: { namespace: 'default', groupLeaderId: 'leader' }
            }, 'member')).toBe('leader')
        })

        it('leaves the session ungrouped when the parent is missing or in another namespace', async () => {
            expect(await spawnWithParent({}, 'gone')).toBeUndefined()
            expect(await spawnWithParent({ other: { namespace: 'elsewhere' } }, 'other')).toBeUndefined()
            expect(await spawnWithParent({ leader: { namespace: 'default' } })).toBeUndefined()
        })
    })

    it('rejects spawn bodies that include message/prompt/text instead of silently stripping', async () => {
        const machine = createMachine()
        const spawnSession = () => { throw new Error('must not spawn') }
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession,
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        for (const key of ['message', 'prompt', 'text'] as const) {
            const response = await app.request('/api/machines/machine-1/spawn', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ directory: '/tmp/x', [key]: 'do the work' })
            })
            expect(response.status).toBe(400)
            const body = await response.json() as { error?: string; code?: string }
            expect(body.code).toBe('spawn_remit_not_supported')
            expect(body.error).toMatch(/spawn-peer|messages/i)
        }
    })

    it('rejects a non-remote headless-agent machine spawn', async () => {
        const machine = createMachine()
        const spawnSession = () => { throw new Error('must not spawn') }
        const engine = {
            getMachine: () => machine,
            getMachineByNamespace: () => machine,
            spawnSession,
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        for (const agent of ['agy', 'dsh']) {
            for (const startingMode of ['local', 'pty']) {
                const response = await app.request('/api/machines/machine-1/spawn', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ directory: '/tmp/x', agent, startingMode })
                })
                expect(response.status).toBe(400)
            }
        }
    })

    describe('PATCH /machines/:id', () => {
        function createApp(engine: Partial<SyncEngine>) {
            const app = new Hono<WebAppEnv>()
            app.use('*', async (c, next) => {
                c.set('namespace', 'default')
                await next()
            })
            app.route('/api', createMachinesRoutes(() => engine as SyncEngine))
            return app
        }

        function patch(app: Hono<WebAppEnv>, body: unknown, machineId = 'machine-1') {
            return app.request(`/api/machines/${machineId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            })
        }

        it('renames a machine', async () => {
            const machine = createMachine()
            let captured: { id: string; displayName: string } | undefined
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async (id: string, displayName: string) => {
                    captured = { id, displayName }
                }
            } as Partial<SyncEngine>)

            const response = await patch(app, { displayName: 'Workstation' })

            expect(response.status).toBe(200)
            expect(captured).toEqual({ id: 'machine-1', displayName: 'Workstation' })
        })

        it('trims the name before storing it', async () => {
            const machine = createMachine()
            let captured: string | undefined
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async (_id: string, displayName: string) => {
                    captured = displayName
                }
            } as Partial<SyncEngine>)

            await patch(app, { displayName: '  Workstation  ' })

            expect(captured).toBe('Workstation')
        })

        it('clears the name when given an empty string', async () => {
            const machine = createMachine()
            let captured: string | undefined
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async (_id: string, displayName: string) => {
                    captured = displayName
                }
            } as Partial<SyncEngine>)

            const response = await patch(app, { displayName: '   ' })

            expect(response.status).toBe(200)
            expect(captured).toBe('')
        })

        it('rejects a name longer than 64 characters', async () => {
            const machine = createMachine()
            let called = false
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async () => {
                    called = true
                }
            } as Partial<SyncEngine>)

            const response = await patch(app, { displayName: 'x'.repeat(65) })

            expect(response.status).toBe(400)
            expect(called).toBe(false)
        })

        it('rejects a body without displayName', async () => {
            const machine = createMachine()
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async () => {}
            } as Partial<SyncEngine>)

            expect((await patch(app, {})).status).toBe(400)
        })

        it('returns 404 for an unknown machine', async () => {
            const app = createApp({
                getMachine: () => undefined,
                renameMachine: async () => {}
            } as Partial<SyncEngine>)

            expect((await patch(app, { displayName: 'Nope' }, 'missing')).status).toBe(404)
        })

        it('returns 403 for a machine in another namespace', async () => {
            const machine = createMachine({ namespace: 'other' })
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async () => {}
            } as Partial<SyncEngine>)

            expect((await patch(app, { displayName: 'Nope' })).status).toBe(403)
        })

        it('maps a concurrency failure to 409', async () => {
            const machine = createMachine()
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async () => {
                    throw new Error('Machine was modified concurrently. Please try again.')
                }
            } as Partial<SyncEngine>)

            expect((await patch(app, { displayName: 'Workstation' })).status).toBe(409)
        })

        it('maps an unexpected failure to 500', async () => {
            const machine = createMachine()
            const app = createApp({
                getMachine: () => machine,
                renameMachine: async () => {
                    throw new Error('disk on fire')
                }
            } as Partial<SyncEngine>)

            expect((await patch(app, { displayName: 'Workstation' })).status).toBe(500)
        })
    })

    it('forwards agent-quotas requests and refresh flag to SyncEngine.getAgentQuotas and rejects older runners with 409', async () => {
        const legacyMachine = createMachine()
        const capableMachine = createMachine({
            id: 'machine-2',
            metadata: {
                host: 'localhost',
                platform: 'darwin',
                happyCliVersion: '1.0.0',
                capabilities: [MACHINE_CAPABILITIES.AgentAvailability, MACHINE_CAPABILITIES.AgentQuotas]
            }
        })
        const calls: Array<{ refresh?: boolean } | undefined> = []
        const engine = {
            getMachine: (id: string) => id === 'machine-2' ? capableMachine : legacyMachine,
            getMachineByNamespace: (id: string) => id === 'machine-2' ? capableMachine : legacyMachine,
            getAgentQuotas: async (_machineId: string, options?: { refresh?: boolean }) => {
                calls.push(options)
                return {
                    accounts: [],
                    fetchedAt: 1700000000000
                }
            }
        } as unknown as Partial<SyncEngine>
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/api', createMachinesRoutes(() => engine as SyncEngine))

        expect((await app.request('/api/machines/machine-1/agent-quotas')).status).toBe(409)
        expect((await app.request('/api/machines/machine-2/agent-quotas')).status).toBe(200)
        expect((await app.request('/api/machines/machine-2/agent-quotas?refresh=1')).status).toBe(200)
        expect(calls).toEqual([{ refresh: false }, { refresh: true }])
    })
})
