import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { CreateSessionTaskRequestSchema, UpdateSessionTaskRequestSchema } from '@hapi/protocol'
import type { SyncEngine } from '../../sync/syncEngine'
import type { SessionTaskErrorResult } from '../../sync/sessionTaskService'
import type { WebAppEnv } from '../middleware/auth'
import { requireSessionFromParam, requireSyncEngine } from './guards'

/** 50 prompts of at most 20 000 characters fit well below this. */
const TASK_REQUEST_MAX_BYTES = 1024 * 1024
const RUN_HISTORY_DEFAULT_LIMIT = 50
const RUN_HISTORY_MAX_LIMIT = 200

const TOO_LARGE = Symbol('too-large')

/** Parse the JSON body; a body over the limit is reported, not treated as invalid. */
async function readJsonBody(c: Context<WebAppEnv>): Promise<unknown> {
    try {
        return await c.req.json()
    } catch (error) {
        if (error instanceof Error && error.name === 'BodyLimitError') return TOO_LARGE
        return null
    }
}

const taskBodyLimit = bodyLimit({
    maxSize: TASK_REQUEST_MAX_BYTES,
    onError: (c) => c.json({ error: 'Task request too large' }, 413)
})

/**
 * Session tasks (SOF-65): repeat and queue prompts the hub sends on its own.
 * Every route is scoped to the session's access check; a task of another
 * session answers 404. Changes emit `session-tasks-changed` (SSE).
 */
export function createSessionTaskRoutes(getSyncEngine: () => SyncEngine | null): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    const errorResponse = (c: Context<WebAppEnv>, result: SessionTaskErrorResult) =>
        c.json({ error: result.error, code: result.code }, result.status)

    app.get('/sessions/:id/tasks', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const session = requireSessionFromParam(c, engine)
        if (session instanceof Response) return session
        c.header('Cache-Control', 'no-store')
        return c.json({ tasks: engine.listSessionTasks(session.sessionId) })
    })

    app.get('/sessions/:id/tasks/history', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const session = requireSessionFromParam(c, engine)
        if (session instanceof Response) return session
        const rawLimit = c.req.query('limit')
        let limit = RUN_HISTORY_DEFAULT_LIMIT
        if (rawLimit !== undefined) {
            const parsed = Number(rawLimit)
            if (!Number.isInteger(parsed) || parsed < 1 || parsed > RUN_HISTORY_MAX_LIMIT) {
                return c.json({ error: 'Invalid limit' }, 400)
            }
            limit = parsed
        }
        c.header('Cache-Control', 'no-store')
        return c.json({ runs: engine.listSessionTaskRuns(session.sessionId, limit) })
    })

    app.post('/sessions/:id/tasks', taskBodyLimit, async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const session = requireSessionFromParam(c, engine)
        if (session instanceof Response) return session
        const body = await readJsonBody(c)
        if (body === TOO_LARGE) return c.json({ error: 'Task request too large' }, 413)
        const parsed = CreateSessionTaskRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body', issues: parsed.error.issues }, 400)
        }
        const result = engine.createSessionTask(session.sessionId, parsed.data)
        if (!result.ok) return errorResponse(c, result)
        return c.json({ task: result.task }, 201)
    })

    app.patch('/sessions/:id/tasks/:taskId', taskBodyLimit, async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const session = requireSessionFromParam(c, engine)
        if (session instanceof Response) return session
        const body = await readJsonBody(c)
        if (body === TOO_LARGE) return c.json({ error: 'Task request too large' }, 413)
        const parsed = UpdateSessionTaskRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body', issues: parsed.error.issues }, 400)
        }
        const result = await engine.updateSessionTask(session.sessionId, c.req.param('taskId'), parsed.data)
        if (!result.ok) return errorResponse(c, result)
        return c.json({ task: result.task })
    })

    app.post('/sessions/:id/tasks/:taskId/run', (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const session = requireSessionFromParam(c, engine)
        if (session instanceof Response) return session
        const result = engine.runSessionTaskNow(session.sessionId, c.req.param('taskId'))
        if (!result.ok) return errorResponse(c, result)
        return c.json({ task: result.task })
    })

    app.delete('/sessions/:id/tasks/:taskId', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const session = requireSessionFromParam(c, engine)
        if (session instanceof Response) return session
        const result = await engine.deleteSessionTask(session.sessionId, c.req.param('taskId'))
        if (!result.ok) return errorResponse(c, result)
        return c.json({ ok: true, prompt: result.prompt })
    })

    return app
}
