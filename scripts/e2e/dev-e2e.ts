#!/usr/bin/env bun
/**
 * G5 end-to-end check against the DEV hub (never prod).
 *
 *   bun scripts/e2e/dev-e2e.ts [--resumes N] [--skip-fork] [--session <id>] [--keep] [--notify]
 *   bun scripts/e2e/dev-e2e.ts --cleanup
 *
 * Steps:
 *   (a) spawn a Claude session in YOLO mode, ask it to remember APFELBAUM and create yolo.txt
 *   (b) check the reply and the file
 *   (c) end the session, resume it, ask for the word (repeated --resumes times, default 1)
 *   (d) /clear, ask again: the word must be gone
 *   (e) fork from the first message and check the fork answers from the first turn
 *
 * Test sessions stay silent (SOF-54): the run makes sure ~/projekte-dev/e2e is
 * muted for good on the dev hub, which covers every session below it, forks
 * included. Agents put ad-hoc test sessions there too. --notify runs in
 * ~/projekte-dev/e2e-notify instead, for tests that need the notifications.
 *
 * A passing run deletes its sessions, its workspace dir and Claude's transcripts
 * again (unless --keep); a failing run keeps them for debugging. --cleanup only
 * removes everything left over from earlier runs under ~/projekte-dev/e2e.
 *
 * Credentials are read from files and never printed:
 *   - /var/lib/hapi/dev/dev-credentials (username=…, password=…, mode 600)
 *   - CLI_API_TOKEN from /etc/hapi/dev.env only to check that it is refused on /api
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const HUB = process.env.HAPI_E2E_HUB ?? 'http://127.0.0.1:3007'
const ENV_FILE = process.env.HAPI_E2E_ENV_FILE ?? '/etc/hapi/dev.env'
const CRED_FILE = process.env.HAPI_E2E_CREDENTIALS ?? '/var/lib/hapi/dev/dev-credentials'
const MUTED_WORKSPACE = join(homedir(), 'projekte-dev', 'e2e')
const NOTIFY_WORKSPACE = join(homedir(), 'projekte-dev', 'e2e-notify')
const WORD = 'APFELBAUM'
const TURN_TIMEOUT_MS = 240_000

if (HUB.includes(':3006')) {
    throw new Error('refusing to run E2E against port 3006 (prod)')
}

const args = process.argv.slice(2)
const resumes = Number(args[args.indexOf('--resumes') + 1] ?? 1) || 1
const skipFork = args.includes('--skip-fork')
// Reuse an existing E2E session (already holding the word) and only run (e) + (d).
const reuseSession = args.includes('--session') ? args[args.indexOf('--session') + 1] : null
const keep = args.includes('--keep')
const cleanupOnly = args.includes('--cleanup')
const notify = args.includes('--notify')
const WORKSPACE = notify ? NOTIFY_WORKSPACE : MUTED_WORKSPACE

function readKeyValueFile(path: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const line of readFileSync(path, 'utf-8').split('\n')) {
        const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
        if (!m) continue
        out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
    }
    return out
}

let jwt = ''
let refreshToken = ''

async function login(): Promise<void> {
    if (!existsSync(CRED_FILE)) {
        throw new Error(`missing ${CRED_FILE} (create the dev account with \`hapi setup --password-stdin\`)`)
    }
    // Stage 5: the CLI access token must no longer open the web API.
    const env = readKeyValueFile(ENV_FILE)
    const legacy = await fetch(`${HUB}/api/auth`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accessToken: env.CLI_API_TOKEN })
    })
    if (legacy.ok) throw new Error('hub still accepts CLI_API_TOKEN on /api/auth')

    const cred = readKeyValueFile(CRED_FILE)
    const res = await fetch(`${HUB}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: cred.username, password: cred.password, client: 'e2e' })
    })
    if (!res.ok) throw new Error(`login failed: HTTP ${res.status}`)
    const body = await res.json() as { token?: string; refreshToken?: string }
    jwt = body.token ?? ''
    refreshToken = body.refreshToken ?? ''
    if (!jwt) throw new Error('login returned no token')
}

/**
 * Signs the run out again. The JWT is bound to its sign-in (SOF-47), so it
 * must stop working right after the logout.
 */
async function logout(): Promise<boolean> {
    if (!refreshToken) return false
    await fetch(`${HUB}/api/auth/logout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken })
    })
    refreshToken = ''
    const after = await fetch(`${HUB}/api/sessions`, { headers: { authorization: `Bearer ${jwt}` } })
    return after.status === 401
}

async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${HUB}/api${path}`, {
        method,
        headers: {
            authorization: `Bearer ${jwt}`,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined
    })
    const text = await res.text()
    let json: any = null
    try { json = text ? JSON.parse(text) : null } catch { json = text }
    if (!res.ok) throw new Error(`${method} ${path} → HTTP ${res.status}: ${typeof json === 'string' ? json : JSON.stringify(json)}`)
    return json as T
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Msg = { id: string; seq?: number; localId?: string | null; content: any; createdAt?: number }

async function messages(sessionId: string): Promise<Msg[]> {
    const page = await api<{ messages: Msg[] }>('GET', `/sessions/${sessionId}/messages?limit=200`)
    return page.messages ?? []
}

function role(m: Msg): string {
    return m.content?.role ?? 'unknown'
}

function collectText(node: unknown, out: string[]): void {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const n of node) collectText(n, out); return }
    const rec = node as Record<string, unknown>
    if (rec.type === 'text' && typeof rec.text === 'string') out.push(rec.text)
    for (const [k, v] of Object.entries(rec)) {
        if (k === 'text' && rec.type === 'text') continue
        collectText(v, out)
    }
}

function assistantText(m: Msg): string {
    if (role(m) === 'user') return ''
    const out: string[] = []
    collectText(m.content, out)
    return out.join('\n')
}

async function session(sessionId: string): Promise<any> {
    const res = await api<any>('GET', `/sessions/${sessionId}`)
    return res.session ?? res
}

/** Send a prompt and wait until the turn finished; returns the assistant text of that turn. */
async function ask(sessionId: string, text: string): Promise<string> {
    const before = await messages(sessionId)
    const seen = new Set(before.map((m) => m.id))
    const localId = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    await api('POST', `/sessions/${sessionId}/messages`, { text, localId })
    const deadline = Date.now() + TURN_TIMEOUT_MS
    let sawUser = false
    while (Date.now() < deadline) {
        await sleep(2000)
        const msgs = await messages(sessionId)
        const fresh = msgs.filter((m) => !seen.has(m.id))
        if (fresh.some((m) => role(m) === 'user')) sawUser = true
        const reply = fresh.map(assistantText).filter(Boolean).join('\n').trim()
        const s = await session(sessionId)
        if (sawUser && reply && !s.thinking) {
            await sleep(1500)
            const s2 = await session(sessionId)
            if (!s2.thinking) return reply
        }
    }
    throw new Error(`timeout waiting for reply to: ${text.slice(0, 40)}`)
}

/** Send a slash command (e.g. /clear) and wait until Claude is idle again. */
async function command(sessionId: string, text: string): Promise<void> {
    await api('POST', `/sessions/${sessionId}/messages`, { text, localId: `e2e-cmd-${Date.now()}` })
    const deadline = Date.now() + TURN_TIMEOUT_MS
    await sleep(5000)
    while (Date.now() < deadline) {
        const s = await session(sessionId)
        if (!s.thinking) { await sleep(3000); if (!(await session(sessionId)).thinking) return }
        await sleep(2000)
    }
    throw new Error(`timeout waiting for ${text}`)
}

async function waitActive(sessionId: string, active: boolean, timeoutMs = 90_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        const s = await session(sessionId)
        if (Boolean(s.active) === active) return
        await sleep(1000)
    }
    throw new Error(`session ${sessionId} did not become ${active ? 'active' : 'inactive'}`)
}

/** Claude Code keeps transcripts in ~/.claude/projects/<path with non-alphanumerics as '-'>. */
function claudeProjectDir(dir: string): string {
    return join(homedir(), '.claude', 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'))
}

/**
 * Delete the E2E sessions whose workspace is one of `dirs` (default: anything
 * under WORKSPACE), then the workspace dirs and Claude's transcripts.
 */
async function cleanup(dirs?: string[]): Promise<void> {
    const targets = dirs ?? (existsSync(WORKSPACE) ? readdirSync(WORKSPACE).map((name) => join(WORKSPACE, name)) : [])
    const list = await api<any>('GET', '/sessions')
    const sessions: any[] = list.sessions ?? list
    const inTargets = (path: unknown) => typeof path === 'string'
        && (dirs ? targets.includes(path) : path.startsWith(`${WORKSPACE}/`))
    let deleted = 0
    for (const s of sessions.filter((s) => inTargets(s.metadata?.path))) {
        if (s.active) {
            // The run's own final archive may still be settling.
            await api('POST', `/sessions/${s.id}/archive`).catch(() => undefined)
            await waitActive(s.id, false)
        }
        await api('DELETE', `/sessions/${s.id}`)
        deleted++
    }
    for (const dir of targets) {
        rmSync(dir, { recursive: true, force: true })
        rmSync(claudeProjectDir(dir), { recursive: true, force: true })
    }
    console.log(`cleanup: ${deleted} session(s), ${targets.length} workspace dir(s) removed`)
}

const results: Array<{ step: string; ok: boolean; detail: string }> = []
function check(step: string, ok: boolean, detail: string): void {
    results.push({ step, ok, detail })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${step}: ${detail}`)
}

async function runSpawnAndResume(machine: any, runDir: string): Promise<string> {
    mkdirSync(runDir, { recursive: true })
    console.log(`machine ${machine.id}, workspace ${runDir}`)

    // (a) spawn + first prompt
    const spawn = await api<any>('POST', `/machines/${machine.id}/spawn`, {
        directory: runDir,
        agent: 'claude',
        yolo: true
    })
    let sessionId: string = spawn.sessionId ?? spawn.session?.id
    if (!sessionId) throw new Error(`spawn failed: ${JSON.stringify(spawn)}`)
    await waitActive(sessionId, true)
    const s0 = await session(sessionId)
    check('a spawn', true, `session ${sessionId} permissionMode=${s0.permissionMode ?? '?'}`)

    const r1 = await ask(sessionId, `Merke dir das Wort ${WORD}. Lege die Datei yolo.txt mit Inhalt ok an. Antworte nur mit OK.`)
    // (b)
    check('b reply', /\bOK\b/i.test(r1), JSON.stringify(r1.slice(0, 80)))
    const file = join(runDir, 'yolo.txt')
    const content = existsSync(file) ? readFileSync(file, 'utf-8').trim() : '<missing>'
    check('b file', content === 'ok', `yolo.txt=${JSON.stringify(content)}`)

    // (c) end + resume (N times)
    for (let i = 1; i <= resumes; i++) {
        await api('POST', `/sessions/${sessionId}/archive`)
        await waitActive(sessionId, false)
        const resumed = await api<any>('POST', `/sessions/${sessionId}/resume`)
        sessionId = resumed.sessionId ?? sessionId
        await waitActive(sessionId, true)
        const r = await ask(sessionId, 'Welches Wort solltest du dir merken? Antworte nur mit dem Wort.')
        check(`c resume #${i}`, r.toUpperCase().includes(WORD), `session ${sessionId}: ${JSON.stringify(r.slice(0, 80))}`)
    }

    return sessionId
}

/** Mute the test workspace on the dev hub for good, unless it already is (SOF-54). */
async function ensureWorkspaceMuted(): Promise<void> {
    const settings = await api<any>('GET', '/hub-settings')
    if (settings.mutedFolders?.[MUTED_WORKSPACE] === null) return
    await api('PUT', '/hub-settings', { mute: { target: 'folder', key: MUTED_WORKSPACE, until: null } })
    console.log(`muted ${MUTED_WORKSPACE} on the dev hub`)
}

async function main(): Promise<void> {
    await login()
    await ensureWorkspaceMuted()
    if (cleanupOnly) {
        await cleanup()
        await logout()
        return
    }
    // The runner may still be registering right after a deploy.
    let machine: any = null
    const machineDeadline = Date.now() + 180_000
    while (!machine && Date.now() < machineDeadline) {
        const machines = await api<any>('GET', '/machines')
        const list: any[] = machines.machines ?? machines
        machine = list.find((m) => m.active !== false) ?? null
        if (!machine) await sleep(3000)
    }
    if (!machine) throw new Error('no machine online (is hapi-dev-runner running?)')

    let sessionId: string
    // Only a fresh run owns its workspace; a reused session is left alone.
    let runDir: string | null = null
    if (reuseSession) {
        sessionId = reuseSession
        const s = await session(sessionId)
        if (!s.active) {
            const resumed = await api<any>('POST', `/sessions/${sessionId}/resume`)
            sessionId = resumed.sessionId ?? sessionId
            await waitActive(sessionId, true)
        }
    } else {
        runDir = join(WORKSPACE, new Date().toISOString().replace(/[:.]/g, '-'))
        sessionId = await runSpawnAndResume(machine, runDir)
    }

    // (e) fork from the first message (before /clear so the source transcript has the word)
    if (!skipFork) {
        try {
            // A fork at message N keeps the turns before N, so fork at the
            // second user message to keep exactly the first turn.
            const users = (await messages(sessionId)).filter((m) => role(m) === 'user' && m.localId)
            const second = users[1]
            const body = second?.localId ? { messageLocalId: second.localId } : { latestCompleted: true }
            const fork = await api<any>('POST', `/sessions/${sessionId}/fork`, body)
            const forkId: string = fork.sessionId
            await waitActive(forkId, true)
            const r = await ask(forkId, 'Welches Wort solltest du dir merken? Antworte nur mit dem Wort.')
            check('e fork', r.toUpperCase().includes(WORD), `fork ${forkId} (${second?.localId ? 'after first turn' : 'latest'}): ${JSON.stringify(r.slice(0, 80))}`)
            await api('POST', `/sessions/${forkId}/archive`).catch(() => undefined)
        } catch (error) {
            check('e fork', false, error instanceof Error ? error.message : String(error))
        }
    }

    // (d) /clear
    // Claude sessions handle /clear natively (the hub /clear route is for shared sessions).
    await command(sessionId, '/clear')
    const rc = await ask(sessionId, 'Welches Wort solltest du dir merken? Wenn du es nicht weißt, antworte nur mit UNBEKANNT.')
    check('d clear', !rc.toUpperCase().includes(WORD), JSON.stringify(rc.slice(0, 80)))

    await api('POST', `/sessions/${sessionId}/archive`).catch(() => undefined)

    const kept = results.filter((r) => !r.ok).length > 0
    if (runDir && !kept && !keep) {
        await cleanup([runDir])
    } else if (runDir) {
        console.log(`kept ${runDir} and its sessions (remove later with --cleanup)`)
    }
    check('f logout revokes the JWT', await logout(), 'old JWT on GET /api/sessions after logout must get 401')
    const failed = results.filter((r) => !r.ok)
    console.log(`\nE2E ${failed.length === 0 ? 'PASSED' : 'FAILED'} (${results.length - failed.length}/${results.length})`)
    process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
    console.error(`E2E ERROR: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
})
