import { Hono } from 'hono'
import { compress } from 'hono/compress'
import { z } from 'zod'
import {
    CreateOrLoadMachineRequestSchema,
    CreateOrLoadSessionRequestSchema,
    isRemovedFlavor,
    PROTOCOL_VERSION,
    SetExternalRefsRequestSchema,
    UpsertExternalRefRequestSchema,
    upsertGithubPrIntoExternalRefs
} from '@hapi/protocol'
import { getConfiguration } from '../../configuration'
import { readSessionSummaryContractEnabled } from '../../config/sessionSummaryContract'
import { getSettingsFile, readSettingsOrThrowCached } from '../../config/settings'
import { buildUserInstructions } from '../../config/userInstructions'
import { stripExternalRefsWhenAwarenessDisabled, externalRefsInMetadataValid } from '../../sync/externalRefsPolicy'
import { cliMetadataWaitingValid } from '../../sync/waitingMetadataPolicy'
import { mapExternalRefRouteError } from '../../sync/externalRefErrors'
import { constantTimeEquals } from '../../utils/crypto'
import { parseAccessToken } from '../../utils/accessToken'
import { acceptsGzip } from '../sseCompression'
import type { Machine, Session, SyncEngine } from '../../sync/syncEngine'
import { SessionIdentityConflictError, SessionNotAdoptableError } from '../../store/sessions'
import { FLAVOR_REMOVED_CODE, removedFlavorMessage } from '../../sync/flavorGate'
import type { Store } from '../../store'
import { internalErrorResponse } from '../internalError'
import type { WebAppEnv } from '../middleware/auth'
import { registerSessionJobRoutes } from './sessions'
import { createActivityRoutes } from './activity'
import { createSessionTaskRoutes } from './sessionTasks'

const bearerSchema = z.string().regex(/^Bearer\s+(.+)$/i)

const getMessagesQuerySchema = z.object({
    afterSeq: z.coerce.number().int().min(0),
    limit: z.coerce.number().int().min(1).max(200).optional()
})

type CliEnv = {
    Variables: {
        namespace: string
    }
}

function resolveSessionForNamespace(
    engine: SyncEngine,
    sessionId: string,
    namespace: string
): { ok: true; session: Session; sessionId: string } | { ok: false; status: 403 | 404; error: string } {
    // CLI callers continue with the returned id (e.g. a runner reopen of a merged-away id).
    const access = engine.resolveSessionAccess(sessionId, namespace, { followRedirects: true })
    if (access.ok) {
        return { ok: true, session: access.session, sessionId: access.sessionId }
    }
    return {
        ok: false,
        status: access.reason === 'access-denied' ? 403 : 404,
        error: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found'
    }
}

function resolveMachineForNamespace(
    engine: SyncEngine,
    machineId: string,
    namespace: string
): { ok: true; machine: Machine } | { ok: false; status: 403 | 404; error: string } {
    const machine = engine.getMachineByNamespace(machineId, namespace)
    if (machine) {
        return { ok: true, machine }
    }
    if (engine.getMachine(machineId)) {
        return { ok: false, status: 403, error: 'Machine access denied' }
    }
    return { ok: false, status: 404, error: 'Machine not found' }
}

/** Operator instructions (SOF-22) for the session's folder; a settings read error only drops them. */
async function readUserInstructions(dataDir: string, session: Session): Promise<string | undefined> {
    try {
        const settings = await readSettingsOrThrowCached(getSettingsFile(dataDir))
        const path = (session.metadata as { path?: unknown } | null)?.path
        return buildUserInstructions(settings, typeof path === 'string' ? path : null)
    } catch {
        return undefined
    }
}

export function createCliRoutes(getSyncEngine: () => SyncEngine | null, store?: Store): Hono<CliEnv> {
    const app = new Hono<CliEnv>()

    app.use('*', async (c, next) => {
        c.header('X-Hapi-Protocol-Version', String(PROTOCOL_VERSION))

        const raw = c.req.header('authorization')
        if (!raw) {
            return c.json({ error: 'Missing Authorization header' }, 401)
        }

        const parsed = bearerSchema.safeParse(raw)
        if (!parsed.success) {
            return c.json({ error: 'Invalid Authorization header' }, 401)
        }

        const token = parsed.data.replace(/^Bearer\s+/i, '')
        const configuration = getConfiguration()
        const parsedToken = parseAccessToken(token)
        if (!parsedToken || !constantTimeEquals(parsedToken.baseToken, configuration.cliApiToken)) {
            return c.json({ error: 'Invalid token' }, 401)
        }

        c.set('namespace', parsedToken.namespace)
        return await next()
    })

    const gzipCompress = compress({ encoding: 'gzip' })
    app.use('*', async (c, next) => {
        if (acceptsGzip(c.req.header('Accept-Encoding'))) {
            await gzipCompress(c, next)
        } else {
            await next()
        }
        const vary = c.res.headers.get('Vary')
        if (!vary) {
            c.res.headers.set('Vary', 'Accept-Encoding')
        } else if (!vary.split(',').some((token) => token.trim().toLowerCase() === 'accept-encoding')) {
            c.res.headers.set('Vary', `${vary}, Accept-Encoding`)
        }
    })

    app.post('/sessions', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const json = await c.req.json().catch(() => null)
        const parsed = CreateOrLoadSessionRequestSchema.safeParse(json)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const namespace = c.get('namespace')
        const machineInput = parsed.data.machine
        if (machineInput) {
            const existingMachine = engine.getMachine(machineInput.id)
            if (existingMachine && existingMachine.namespace !== namespace) {
                return c.json({ error: 'Machine access denied' }, 403)
            }
            engine.getOrCreateMachine(
                machineInput.id,
                machineInput.metadata,
                machineInput.runnerState ?? null,
                namespace
            )
        }

        try {
            const metadata = stripExternalRefsWhenAwarenessDisabled(
                parsed.data.metadata,
                getConfiguration().githubPrAwareness
            )
            // The hub alone decides group membership (machine spawn). Dropping
            // the key lets the store carry the stub's own value forward.
            if (metadata && typeof metadata === 'object') {
                delete (metadata as Record<string, unknown>).groupLeaderId
            }
            if (!externalRefsInMetadataValid(metadata)) {
                return c.json({ error: 'Invalid metadata.externalRefs' }, 400)
            }
            if (!cliMetadataWaitingValid(metadata)) {
                return c.json({ error: 'Invalid metadata.waiting' }, 400)
            }
            // Legacy read-only gate: an older CLI must not (re)attach a
            // session of an agent this build no longer supports.
            const requestedFlavor = metadata && typeof metadata === 'object'
                ? (metadata as { flavor?: unknown }).flavor
                : undefined
            if (typeof requestedFlavor === 'string' && isRemovedFlavor(requestedFlavor)) {
                return c.json({ error: removedFlavorMessage(requestedFlavor), code: FLAVOR_REMOVED_CODE }, 409)
            }
            const session = parsed.data.adopt === true && parsed.data.id
                ? engine.adoptPreallocatedSession(
                    parsed.data.id,
                    parsed.data.tag,
                    metadata,
                    parsed.data.agentState ?? null,
                    namespace,
                    parsed.data.model,
                    parsed.data.effort,
                    parsed.data.modelReasoningEffort
                )
                : engine.getOrCreateSession(
                    parsed.data.tag,
                    metadata,
                    parsed.data.agentState ?? null,
                    namespace,
                    parsed.data.model,
                    parsed.data.effort,
                    parsed.data.modelReasoningEffort,
                    parsed.data.id
                )
            const dataDir = getConfiguration().dataDir
            const sessionSummaryContract = await readSessionSummaryContractEnabled(dataDir)
            const userInstructions = await readUserInstructions(dataDir, session)
            return c.json({ session, sessionSummaryContract, ...(userInstructions ? { userInstructions } : {}) })
        } catch (error) {
            if (error instanceof SessionIdentityConflictError) {
                return c.json({ error: error.message }, 409)
            }
            if (error instanceof SessionNotAdoptableError) {
                const status = error.message === 'Session not found' ? 404 : 409
                return c.json({ error: error.message }, status)
            }
            throw error
        }
    })

    // CLI-token access for `hapi job` / MCP `session_job` and `hapi usage`.
    // CLI_API_TOKEN is not accepted on /api; these are the CLI's own copies.
    app.get('/sessions', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const sessions = engine.getSessionsByNamespace(c.get('namespace'))
            .slice()
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, 500)
            .map((session) => ({ id: session.id, active: session.active }))
        return c.json({ sessions })
    })
    const bridge = new Hono<WebAppEnv>()
    registerSessionJobRoutes(bridge, getSyncEngine)
    // SOF-165: `hapi task` / MCP `session_task` (reminders the agent sets for itself).
    bridge.route('/', createSessionTaskRoutes(getSyncEngine))
    if (store) {
        bridge.route('/', createActivityRoutes(store))
    }
    app.route('/', bridge as unknown as Hono<CliEnv>)

    app.get('/sessions/resumable', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const namespace = c.get('namespace')
        const machineId = c.req.query('machineId') || undefined
        const sessions = engine.listLocalResumableSessions(namespace, { machineId })
        return c.json({ sessions })
    })

    // Registered before `/sessions/:id/*` so the literal segment wins.
    app.get('/sessions/resume-target-by-agent', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const flavor = c.req.query('flavor')
        const agentSessionId = c.req.query('agentSessionId')?.trim()
        if (flavor !== 'claude' || !agentSessionId) {
            return c.json({ error: 'Invalid query' }, 400)
        }

        const namespace = c.get('namespace')
        const machineId = c.req.query('machineId') || undefined
        const result = engine.resolveLocalResumeTargetByAgentSessionId(agentSessionId, namespace, { machineId })
        if (result.type === 'error') {
            return c.json({ error: result.message, code: result.code }, 409)
        }
        return c.json({ target: result.target, historical: result.historical })
    })

    app.get('/sessions/:id/resume-target', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const namespace = c.get('namespace')
        const result = engine.resolveLocalResumeTarget(c.req.param('id'), namespace)
        if (result.type === 'error') {
            const status = result.code === 'access_denied' ? 403
                : result.code === 'session_not_found' ? 404
                    : 409
            return c.json({ error: result.message, code: result.code }, status)
        }

        return c.json({ target: result.target })
    })

app.post('/sessions/:id/prepare-local-resume', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const namespace = c.get('namespace')
        let result: Awaited<ReturnType<SyncEngine['prepareLocalResume']>>
        try {
            result = await engine.prepareLocalResume(c.req.param('id'), namespace)
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : 'Failed to prepare session', code: 'prepare_failed' }, 409)
        }
        if (result.type === 'error') {
            const status = result.code === 'access_denied' ? 403
                : result.code === 'session_not_found' ? 404
                    : 409
            return c.json({ error: result.message, code: result.code }, status)
        }
        return c.json({ ok: true, revived: result.revived })
    })

    app.post('/sessions/:id/handoff-local', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const namespace = c.get('namespace')
        const result = await engine.handoffSessionToLocal(c.req.param('id'), namespace)
        if (result.type === 'error') {
            const status = result.code === 'access_denied' ? 403
                : result.code === 'session_not_found' ? 404
                    : result.code === 'already_local' || result.code === 'control_mode_not_applicable' ? 409
                        : 500
            return c.json({ error: result.message, code: result.code }, status)
        }

        return c.json({ ok: true })
    })

    app.get('/sessions/:id', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const sessionId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveSessionForNamespace(engine, sessionId, namespace)
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }
        const dataDir = getConfiguration().dataDir
        const sessionSummaryContract = await readSessionSummaryContractEnabled(dataDir)
        const userInstructions = await readUserInstructions(dataDir, resolved.session)
        return c.json({
            session: resolved.session,
            sessionSummaryContract,
            ...(userInstructions ? { userInstructions } : {})
        })
    })

    app.get('/sessions/:id/messages', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const sessionId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveSessionForNamespace(engine, sessionId, namespace)
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }

        const parsed = getMessagesQuerySchema.safeParse(c.req.query())
        if (!parsed.success) {
            return c.json({ error: 'Invalid query' }, 400)
        }

        const limit = parsed.data.limit ?? 200
        // Future-scheduled rows are excluded from CLI backfill — see
        // messages.ts:getDeliverableMessagesAfter for the rationale.  The
        // mature-scan path (releaseMatureScheduledMessages) is the sole
        // emit channel for scheduled rows.
        const messages = engine.getDeliverableMessagesAfter(resolved.sessionId, {
            afterSeq: parsed.data.afterSeq,
            limit,
            now: Date.now()
        })
        return c.json({ messages })
    })

    app.get('/features', (c) => {
        const configuration = getConfiguration()
        return c.json({
            githubPrAwareness: {
                enabled: configuration.githubPrAwareness,
                source: configuration.sources.githubPrAwareness
            }
        })
    })

    app.get('/sessions/:id/external-refs', async (c) => {
        const configuration = getConfiguration()
        if (!configuration.githubPrAwareness) {
            return c.json({
                error: 'GitHub PR awareness is disabled',
                code: 'github_pr_awareness_disabled'
            }, 403)
        }

        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const sessionId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveSessionForNamespace(engine, sessionId, namespace)
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }

        const externalRefs = resolved.session.metadata?.externalRefs ?? []
        return c.json({ externalRefs })
    })

    app.put('/sessions/:id/external-refs', async (c) => {
        const configuration = getConfiguration()
        if (!configuration.githubPrAwareness) {
            return c.json({
                error: 'GitHub PR awareness is disabled',
                code: 'github_pr_awareness_disabled'
            }, 403)
        }

        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const sessionId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveSessionForNamespace(engine, sessionId, namespace)
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SetExternalRefsRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body: externalRefs is required' }, 400)
        }

        try {
            await engine.setSessionExternalRefs(resolved.sessionId, parsed.data.externalRefs)
            return c.json({ ok: true, externalRefs: parsed.data.externalRefs })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to update external refs'
            if (message.includes('concurrently') || message.includes('version')) {
                return c.json({ error: message }, 409)
            }
            return internalErrorResponse(c, error, 'Failed to update external refs')
        }
    })

    app.post('/sessions/:id/external-refs/upsert', async (c) => {
        const configuration = getConfiguration()
        if (!configuration.githubPrAwareness) {
            return c.json({
                error: 'GitHub PR awareness is disabled',
                code: 'github_pr_awareness_disabled'
            }, 403)
        }

        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const sessionId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveSessionForNamespace(engine, sessionId, namespace)
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }

        const body = await c.req.json().catch(() => null)
        const parsed = UpsertExternalRefRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body: ref is required' }, 400)
        }

        const ref = parsed.data.ref
        try {
            const externalRefs = await engine.mutateSessionExternalRefs(resolved.sessionId, (current) =>
                upsertGithubPrIntoExternalRefs(current, ref)
            )
            return c.json({ ok: true, externalRefs })
        } catch (error) {
            const mapped = mapExternalRefRouteError(error, 'Failed to upsert external ref')
            return c.json({ error: mapped.message }, mapped.status)
        }
    })

    app.post('/sessions/:id/external-refs/remove-primary', async (c) => {
        const configuration = getConfiguration()
        if (!configuration.githubPrAwareness) {
            return c.json({
                error: 'GitHub PR awareness is disabled',
                code: 'github_pr_awareness_disabled'
            }, 403)
        }

        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const sessionId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveSessionForNamespace(engine, sessionId, namespace)
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }

        try {
            const externalRefs = await engine.mutateSessionExternalRefs(resolved.sessionId, (current) =>
                current.filter((candidate) => candidate.kind !== 'github_pr' || candidate.role !== 'primary')
            )
            return c.json({ ok: true, externalRefs })
        } catch (error) {
            const mapped = mapExternalRefRouteError(error, 'Failed to remove primary external ref')
            return c.json({ error: mapped.message }, mapped.status)
        }
    })

    app.post('/machines', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const json = await c.req.json().catch(() => null)
        const parsed = CreateOrLoadMachineRequestSchema.safeParse(json)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const namespace = c.get('namespace')
        const existing = engine.getMachine(parsed.data.id)
        if (existing && existing.namespace !== namespace) {
            return c.json({ error: 'Machine access denied' }, 403)
        }
        const machine = engine.getOrCreateMachine(parsed.data.id, parsed.data.metadata, parsed.data.runnerState ?? null, namespace)
        return c.json({ machine })
    })

    app.get('/machines/:id', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const machineId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveMachineForNamespace(engine, machineId, namespace)
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }
        return c.json({ machine: resolved.machine })
    })

    return app
}
