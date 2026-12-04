import { afterEach, describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import type { LocalTranscript, LocalTranscriptSummary } from '@hapi/protocol/localTranscript'
import type { Machine, SyncEngine } from '../../../sync/syncEngine'
import type { WebAppEnv } from '../../middleware/auth'
import { Store } from '../../../store'
import { CLAUDE_LOCAL_SESSION_SOURCE} from './sources'
import { createLocalSessionRoutes } from './createLocalSessionRoutes'
import { fetchLocalTranscriptSummaries, fetchLocalTranscriptsByIds } from './fetchLocalTranscripts'

function machine(id = 'm-1', capabilities: string[] = ['local-session-import']): Machine {
    return {
        id,
        namespace: 'default',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: { host: `${id}.local`, platform: 'darwin', happyCliVersion: 'test', capabilities },
        metadataVersion: 1,
        runnerState: null,
        runnerStateVersion: 1,
        health: null
    }
}

function piSummary(): LocalTranscriptSummary {
    return {
        flavor: 'pi' as never,
        id: 'pi-1',
        title: 'Pi session',
        lastUserMessage: 'hello',
        cwd: '/tmp/project',
        file: '/tmp/pi-1.jsonl',
        modifiedAt: 1,
        messageCount: 3,
        launch: { model: 'gemini-3.8-flash', effort: 'low' },
        extra: { model: 'gemini-3.8-flash', thinkingLevel: 'low', leafEntryId: 'e3' }
    }
}

function piTranscript(): LocalTranscript {
    return {
        ...piSummary(),
        messages: [
            {
                id: 'pi:pi-1:e1:user',
                createdAt: 1,
                content: { role: 'user', content: { type: 'text', text: 'hello' }, meta: { sentFrom: 'cli' } },
                anchor: 'e1',
                historyPoint: 'e1'
            }
        ],
        anchorOrder: ['e1'],
        cursor: 'e1'
    }
}

function harness(overrides: {
    summaries?: Array<LocalTranscriptSummary | LocalTranscript>
    transcripts?: Array<LocalTranscriptSummary | LocalTranscript>
    machineCapabilities?: string[]
    rpcError?: string
    namespace?: string
    onlineMachines?: Machine[]
    sources?: import('./sources').HubLocalSessionSource[]
} = {}) {
    const store = new Store(':memory:')
    const calls: Array<{ method: string; payload: unknown }> = []
    const appliedConfigs: Array<Record<string, unknown>> = []
    const summaries = overrides.summaries ?? [piSummary()]
    const transcripts = overrides.transcripts ?? [piTranscript()]
    const machineInstance = machine('m-1', overrides.machineCapabilities ?? ['local-session-import'])
    const onlineMachines = overrides.onlineMachines ?? [machineInstance]
    const engine = {
        getOnlineMachinesByNamespace: () => onlineMachines,
        getSessionsByNamespace: () => [],
        listLocalSessionsForMachine: async (_machineId: string, payload: { flavor: string; sessionIds?: string[] | null }) => {
            calls.push({ method: 'listLocalSessions', payload })
            if (overrides.rpcError) return { success: false, error: overrides.rpcError }
            const wanted = payload.sessionIds ?? null
            const source = wanted ? transcripts : summaries
            return {
                success: true,
                sessions: wanted
                    ? source.filter((session) => 'messages' in session && (wanted as string[]).includes(session.id))
                    : source
            }
        },
        recordSessionActivity: () => {},
        handleRealtimeEvent: () => {},
        applySessionConfig: async (_sessionId: string, config: Record<string, unknown>) => {
            appliedConfigs.push(config)
        }
    } as unknown as SyncEngine
    const namespace = overrides.namespace ?? 'default'
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', namespace)
        await next()
    })
    app.route('/api', createLocalSessionRoutes({
        store,
        getSyncEngine: () => engine,
        sources: overrides.sources ?? [CLAUDE_LOCAL_SESSION_SOURCE]
    }))
    return { store, engine, app, calls, appliedConfigs }
}

describe('generic local session routes', () => {
    const stores: Store[] = []
    afterEach(() => {
        for (const store of stores.splice(0)) store.close()
    })

    it('returns 503 when no machine is online', async () => {
        const { app } = harness({ onlineMachines: [] })
        const response = await app.request('/api/claude/sessions')
        expect(response.status).toBe(503)
    })

    it('returns 503 with the RPC error when the machine fetch fails', async () => {
        const { app } = harness({ rpcError: 'runner exploded' })
        const response = await app.request('/api/claude/sessions')
        const body = await response.json() as { success: boolean; error: string }
        expect(response.status).toBe(503)
        expect(body.error).toBe('runner exploded')
    })

    it('applies the requested Claude model, effort and permission mode to the import', async () => {
        const claude: LocalTranscript = {
            flavor: 'claude',
            id: 'claude-1',
            title: 'Claude session',
            lastUserMessage: 'hello',
            cwd: '/tmp/project',
            file: '/tmp/claude-1.jsonl',
            modifiedAt: 1,
            messages: [{
                id: 'claude:u1',
                createdAt: 1,
                content: { role: 'user', content: { type: 'text', text: 'hello' }, meta: { sentFrom: 'cli' } },
                anchor: 'u1'
            }]
        }
        const { app, store, appliedConfigs } = harness({ sources: [CLAUDE_LOCAL_SESSION_SOURCE], summaries: [claude], transcripts: [claude] })
        stores.push(store)
        const response = await app.request('/api/claude/import-sessions', {
            method: 'POST',
            body: JSON.stringify({ sessionIds: ['claude-1'], model: 'opus', effort: 'high', permissionMode: 'plan' })
        })
        const body = await response.json() as { results: Array<Record<string, unknown>> }
        expect(body.results[0]).toMatchObject({ claudeSessionId: 'claude-1', action: 'created' })
        expect(appliedConfigs).toEqual([{ model: 'opus', effort: 'high', permissionMode: 'plan' }])
    })

    it('enforces the claude import limit with a 400 before any RPC', async () => {
        const { app, calls } = harness({ sources: [CLAUDE_LOCAL_SESSION_SOURCE] })
        const response = await app.request('/api/claude/import-sessions', {
            method: 'POST',
            body: JSON.stringify({ sessionIds: Array.from({ length: 201 }, (_, index) => `claude-${index}`) })
        })
        expect(response.status).toBe(400)
        const body = await response.json() as { success: boolean; error?: string }
        expect(body.success).toBe(false)
        expect(body.error).toContain('200')
        expect(calls).toHaveLength(0)
    })

})

describe('fetchLocalTranscripts', () => {
    const stores: Store[] = []
    afterEach(() => {
        for (const store of stores.splice(0)) store.close()
    })

})