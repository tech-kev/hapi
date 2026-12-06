import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import type { Session } from '@hapi/protocol/types'
import { Store } from '../../store'
import { SessionTaskRunner } from '../../sync/sessionTaskRunner'
import { SessionTaskService } from '../../sync/sessionTaskService'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createSessionTaskRoutes } from './sessionTasks'

describe('session task routes (SOF-65)', () => {
    let store: Store
    let session: Session
    let app: Hono<WebAppEnv>
    let engineAvailable: boolean

    beforeEach(() => {
        store = new Store(':memory:')
        const stored = store.sessions.getOrCreateSession('routes', { path: '/w', host: 'h' }, null, 'default')
        session = { id: stored.id, namespace: 'default', active: true, thinking: false, metadata: { path: '/w', host: 'h' } } as unknown as Session
        const runner = new SessionTaskRunner({
            store,
            getSession: () => session,
            isIdle: () => true,
            wake: () => ({ type: 'active' }),
            sendPrompt: async () => {},
            cancelPrompt: async () => 'none',
            quotaBlockedUntil: () => null,
            onTasksChanged: () => {}
        })
        const service = new SessionTaskService({ store, runner, cancelPrompt: async () => 'none', onTasksChanged: () => {} })
        const engine = {
            resolveSessionAccess: (id: string, namespace: string) => {
                if (id !== session.id) return { ok: false as const, reason: 'not-found' as const }
                if (namespace !== 'default') return { ok: false as const, reason: 'access-denied' as const }
                return { ok: true as const, sessionId: session.id, session }
            },
            listSessionTasks: (id: string) => service.list(id),
            listSessionTaskRuns: (id: string, limit: number) => service.listRuns(id, limit),
            createSessionTask: (id: string, body: Parameters<SessionTaskService['create']>[1]) => service.create(id, body),
            updateSessionTask: (id: string, taskId: string, patch: Parameters<SessionTaskService['update']>[2]) => service.update(id, taskId, patch),
            runSessionTaskNow: (id: string, taskId: string) => service.runNow(id, taskId),
            deleteSessionTask: (id: string, taskId: string) => service.delete(id, taskId)
        } as unknown as SyncEngine
        engineAvailable = true
        app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', c.req.header('x-ns') ?? 'default')
            await next()
        })
        app.route('/api', createSessionTaskRoutes(() => (engineAvailable ? engine : null)))
    })
    afterEach(() => store.close())

    const json = (method: string, body: unknown) => ({
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    })

    it('creates, lists, edits, runs and deletes a task', async () => {
        const created = await app.request(`/api/sessions/${session.id}/tasks`, json('POST', { kind: 'repeat', text: 'status?', intervalMs: 3_600_000 }))
        expect(created.status).toBe(201)
        const { task } = await created.json() as { task: { id: string } }

        const list = await app.request(`/api/sessions/${session.id}/tasks`)
        expect((await list.json() as { tasks: unknown[] }).tasks).toHaveLength(1)

        const patched = await app.request(`/api/sessions/${session.id}/tasks/${task.id}`, json('PATCH', { paused: true }))
        expect(patched.status).toBe(200)
        expect((await patched.json() as { task: { paused: boolean } }).task.paused).toBe(true)

        const run = await app.request(`/api/sessions/${session.id}/tasks/${task.id}/run`, { method: 'POST' })
        expect((await run.json() as { task: { paused: boolean } }).task.paused).toBe(false)

        const deleted = await app.request(`/api/sessions/${session.id}/tasks/${task.id}`, { method: 'DELETE' })
        expect(await deleted.json()).toEqual({ ok: true, prompt: 'none' })

        const history = await app.request(`/api/sessions/${session.id}/tasks/history?limit=5`)
        expect(history.status).toBe(200)
        expect(await history.json()).toEqual({ runs: [] })
    })

    it('validates bodies and limits', async () => {
        const tooShort = await app.request(`/api/sessions/${session.id}/tasks`, json('POST', { kind: 'repeat', text: 'x', intervalMs: 1_000 }))
        expect(tooShort.status).toBe(400)
        const blank = await app.request(`/api/sessions/${session.id}/tasks`, json('POST', { kind: 'queue', items: [{ text: '  ' }], intervalMs: 0 }))
        expect(blank.status).toBe(400)
        const past = await app.request(`/api/sessions/${session.id}/tasks`, json('POST', { kind: 'queue', items: [{ text: 'a' }], intervalMs: 0, startAt: 1 }))
        expect(past.status).toBe(400)
        expect((await past.json() as { code: string }).code).toBe('invalid_start_at')
        const emptyPatch = await app.request(`/api/sessions/${session.id}/tasks/x`, json('PATCH', {}))
        expect(emptyPatch.status).toBe(400)
        const badLimit = await app.request(`/api/sessions/${session.id}/tasks/history?limit=0`)
        expect(badLimit.status).toBe(400)
        const big = await app.request(`/api/sessions/${session.id}/tasks`, json('POST', { kind: 'repeat', text: 'x'.repeat(2 * 1024 * 1024), intervalMs: 60_000 }))
        expect(big.status).toBe(413)
    })

    it('scopes to the session and answers 404, 403 and 503', async () => {
        expect((await app.request('/api/sessions/nope/tasks')).status).toBe(404)
        expect((await app.request(`/api/sessions/${session.id}/tasks`, { headers: { 'x-ns': 'other' } })).status).toBe(403)
        expect((await app.request(`/api/sessions/${session.id}/tasks/missing`, json('PATCH', { paused: true }))).status).toBe(404)
        engineAvailable = false
        expect((await app.request(`/api/sessions/${session.id}/tasks`)).status).toBe(503)
    })
})
