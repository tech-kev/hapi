import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Metadata } from '@/api/types'
import { Session } from './session'
import { getProjectPath } from './utils/path'
import { decideResumeGuard } from './utils/claudeResumeGuard'

vi.mock('@/ui/logger', () => ({
    logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), debugLargeJson: vi.fn() }
}))

let configDir: string
const workDir = '/tmp/hapi-resume-guard-project'

beforeEach(() => {
    configDir = mkdtempSync(join(tmpdir(), 'hapi-resume-guard-'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', configDir)
})

afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(configDir, { recursive: true, force: true })
})

function writeTranscript(id: string, uuids: string[]): void {
    const dir = getProjectPath(workDir)
    mkdirSync(dir, { recursive: true })
    const lines = uuids.map((uuid, i) => JSON.stringify({
        type: i % 2 === 0 ? 'user' : 'assistant',
        uuid,
        parentUuid: i === 0 ? null : uuids[i - 1],
        sessionId: id
    }))
    writeFileSync(join(dir, `${id}.jsonl`), lines.join('\n') + '\n')
}

function makeSession(opts: { metadata: Metadata; resumeId: string | null; claudeArgs?: string[]; claudeRewind?: boolean }) {
    let metadata = opts.metadata
    const events: Array<{ type: string; message?: string }> = []
    const found: string[] = []
    const session = new Session({
        api: {} as never,
        client: {
            updateMetadata(updater: (current: Metadata) => Metadata) {
                metadata = updater(metadata)
            },
            getMetadata: () => (opts.claudeRewind ? { ...metadata, claudeRewind: {} } : metadata),
            sendSessionEvent(event: { type: string; message?: string }) {
                events.push(event)
            },
            keepAlive() {},
            emitMessagesConsumed() {}
        } as never,
        path: workDir,
        logPath: '/tmp/test.log',
        sessionId: opts.resumeId,
        claudeArgs: opts.claudeArgs,
        mcpServers: {},
        messageQueue: { onBatchConsumed: null } as never,
        onModeChange: () => {},
        startedBy: 'runner',
        startingMode: 'remote',
        hookSettingsPath: '/tmp/hooks.json'
    })
    session.addSessionFoundCallback((id) => found.push(id))
    return { session, metadata: () => metadata, events, found }
}

const base: Metadata = { path: workDir, host: 'h' } as Metadata

describe('Claude resume guard (tiann/hapi#1933)', () => {
    it('keeps the last good transcript when Claude starts a fresh id on resume', () => {
        writeTranscript('claude-a', ['u1', 'a1', 'u2', 'a2'])
        writeTranscript('claude-b', ['x1'])
        const { session, metadata, events, found } = makeSession({
            metadata: { ...base, claudeSessionId: 'claude-a', claudeSessionIdHistory: ['claude-0'] },
            resumeId: 'claude-a'
        })

        session.onSessionFound('claude-b')

        expect(metadata().claudeSessionId).toBe('claude-a')
        expect(metadata().claudeSessionIdHistory).toEqual(['claude-0', 'claude-b'])
        expect(session.sessionId).toBe('claude-b')
        expect(found).toEqual(['claude-b'])
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({ type: 'message' })
        expect(events[0].message).toContain('claude-a')
        expect(events[0].message).toContain('claude-b')

        // The same stray id again neither overwrites nor repeats the event.
        session.onSessionFound('claude-b')
        expect(metadata().claudeSessionId).toBe('claude-a')
        expect(events).toHaveLength(1)
    })

    it('adopts a confirmed resume and later rotations normally', () => {
        writeTranscript('claude-a', ['u1', 'a1'])
        const { session, metadata, events } = makeSession({
            metadata: { ...base, claudeSessionId: 'claude-a' },
            resumeId: 'claude-a'
        })

        session.onSessionFound('claude-a')
        expect(session.getResumeGuardId()).toBeNull()
        session.onSessionFound('claude-c')
        expect(metadata().claudeSessionId).toBe('claude-c')
        expect(metadata().claudeSessionIdHistory).toEqual(['claude-a'])
        expect(events).toHaveLength(0)
    })

    it('accepts a rotated id whose transcript carries the previous history', () => {
        writeTranscript('claude-a', ['u1', 'a1', 'u2', 'a2'])
        writeTranscript('claude-b', ['u1', 'a1', 'u2', 'a2', 'u3'])
        const { session, metadata, events } = makeSession({
            metadata: { ...base, claudeSessionId: 'claude-a' },
            resumeId: 'claude-a'
        })

        session.onSessionFound('claude-b')
        expect(metadata().claudeSessionId).toBe('claude-b')
        expect(metadata().claudeSessionIdHistory).toEqual(['claude-a'])
        expect(events).toHaveLength(0)
    })

    it('treats /clear as an intentional new conversation', () => {
        writeTranscript('claude-a', ['u1', 'a1'])
        const { session, metadata, events } = makeSession({
            metadata: { ...base, claudeSessionId: 'claude-a' },
            resumeId: 'claude-a'
        })

        session.clearSessionId()
        session.onSessionFound('claude-new')
        expect(metadata().claudeSessionId).toBe('claude-new')
        expect(events).toHaveLength(0)
    })

    it('treats a fork as an intentional new id', () => {
        writeTranscript('claude-a', ['u1', 'a1'])
        const { session, metadata, events } = makeSession({
            metadata: { ...base, claudeSessionId: 'claude-a' },
            resumeId: 'claude-a',
            claudeArgs: ['--fork-session']
        })

        session.onSessionFound('claude-fork', { forkedFrom: 'claude-a' } as Partial<Metadata>)
        expect(metadata().claudeSessionId).toBe('claude-fork')
        expect(events).toHaveLength(0)
    })

    it('treats a pending rewind as an intentional new id', () => {
        writeTranscript('claude-a', ['u1', 'a1'])
        const { session, metadata, events } = makeSession({
            metadata: { ...base, claudeSessionId: 'claude-a' },
            resumeId: 'claude-a',
            claudeRewind: true
        })

        session.onSessionFound('claude-rewound')
        expect(metadata().claudeSessionId).toBe('claude-rewound')
        expect(events).toHaveLength(0)
    })

    it('does not guard fresh sessions', () => {
        const { session, metadata, events } = makeSession({ metadata: base, resumeId: null })
        session.onSessionFound('claude-first')
        expect(metadata().claudeSessionId).toBe('claude-first')
        expect(events).toHaveLength(0)
    })

    it('arms the guard from --resume in claudeArgs when no session id is passed', () => {
        const { session } = makeSession({ metadata: base, resumeId: null, claudeArgs: ['--resume', 'claude-arg-1'] })
        expect(session.getResumeGuardId()).toBe('claude-arg-1')
    })
})

describe('decideResumeGuard', () => {
    it('keeps the previous id when the new transcript shares nothing', () => {
        expect(decideResumeGuard({
            requestedId: 'a',
            reportedId: 'b',
            workingDirectory: '/x',
            continues: () => false
        })).toEqual({ action: 'keep-previous', requestedId: 'a', reportedId: 'b' })
    })

    it('adopts without a guard or on the same id', () => {
        expect(decideResumeGuard({ requestedId: null, reportedId: 'b', workingDirectory: '/x' }).action).toBe('adopt')
        expect(decideResumeGuard({ requestedId: 'b', reportedId: 'b', workingDirectory: '/x' }).action).toBe('adopt')
    })
})
