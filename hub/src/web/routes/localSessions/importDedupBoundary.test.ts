import { afterEach, describe, expect, it } from 'bun:test'
import type { LocalTranscript } from '@hapi/protocol/localTranscript'
import { RpcRegistry } from '../../../socket/rpcRegistry'
import { Store } from '../../../store'
import { SyncEngine, type Machine } from '../../../sync/syncEngine'
import { importLocalTranscript } from './importLocalTranscript'
import { CLAUDE_LOCAL_SESSION_SOURCE} from './sources'

/**
 * An explicit import only reuses a HAPI session recorded on the machine it
 * read the transcript from. The agent-id dedup that runs on keepalives and
 * resumes must keep the same machine boundary: it must not merge the
 * imported row into another machine's session, or the other way round.
 */

function machine(id: string): Machine {
    return {
        id,
        namespace: 'default',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: { host: `${id}.local`, platform: 'linux', happyCliVersion: 'test', workspaceRoots: ['/tmp/project'] },
        metadataVersion: 1,
        runnerState: null,
        runnerStateVersion: 1,
        health: null
    }
}

function userContent(text: string) {
    return { role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'cli' } } as const
}

function agentContent(message: string) {
    return {
        role: 'agent',
        content: { type: 'codex', data: { type: 'message', message, id: 'agent-1' } },
        meta: { sentFrom: 'cli' }
    } as const
}

function codexTranscript(id: string, contents: unknown[]): LocalTranscript {
    return {
        flavor: 'codex' as never,
        id,
        title: `Codex ${id}`,
        lastUserMessage: 'run the tests',
        cwd: '/tmp/project',
        file: '/tmp/thread.jsonl',
        modifiedAt: 1_000,
        messages: contents.map((content, index) => ({
            id: `codex-desktop:${id}:${index}`,
            content: content as LocalTranscript['messages'][number]['content']
        }))
    }
}

function claudeTranscript(id: string, texts: string[]): LocalTranscript {
    return {
        flavor: 'claude',
        id,
        title: `Claude ${id}`,
        lastUserMessage: texts[0] ?? null,
        cwd: '/tmp/project',
        file: `/tmp/.claude/projects/p/${id}.jsonl`,
        modifiedAt: 1_000,
        messages: texts.map((text, index) => ({
            id: `claude:u${index}`,
            createdAt: 1_100 + index,
            content: userContent(text),
            anchor: `u${index}`
        }))
    }
}

function socketServerStub() {
    // Keepalives replay queued messages to the session's CLI room.
    const room = { emit() {} }
    return { of: () => ({ to: () => room }) }
}

async function settle(): Promise<void> {
    // Dedup runs as a fire-and-forget promise after session-updated.
    for (let round = 0; round < 5; round += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5))
    }
}

describe('explicit import vs agent-id dedup', () => {
    const cleanups: Array<() => void> = []
    afterEach(() => {
        for (const cleanup of cleanups.splice(0)) cleanup()
    })

    function setup() {
        const store = new Store(':memory:')
        const engine = new SyncEngine(store, socketServerStub() as never, new RpcRegistry(), { broadcast() {} } as never)
        cleanups.push(() => {
            engine.stop()
            store.close()
        })
        return { store, engine }
    }

    function seedSession(
        store: Store,
        engine: SyncEngine,
        tag: string,
        metadata: Record<string, unknown>,
        texts: string[]
    ): string {
        const session = engine.getOrCreateSession(tag, { path: '/tmp/project', host: 'h', ...metadata }, null, 'default')
        texts.forEach((text, index) => {
            store.messages.addMessage(session.id, userContent(text), `${tag}-${index}`)
        })
        return session.id
    }

    it("keeps another machine's Claude session with the same native id untouched", async () => {
        const { store, engine } = setup()
        const otherMachineSession = seedSession(store, engine, 'claude-other-machine', {
            flavor: 'claude',
            machineId: 'machine-b',
            claudeSessionId: 'claude-1'
        }, ['claude on machine b'])
        engine.handleSessionAlive({ sid: otherMachineSession, time: Date.now() })

        const outcome = await importLocalTranscript({
            store,
            engine,
            namespace: 'default',
            source: CLAUDE_LOCAL_SESSION_SOURCE,
            transcript: claudeTranscript('claude-1', ['hello', 'again']),
            machine: machine('machine-a')
        })
        expect(outcome).toMatchObject({ action: 'created', appended: 2 })
        engine.handleSessionAlive({ sid: otherMachineSession, time: Date.now() })
        await settle()

        expect(store.sessions.getSessionByNamespace(outcome.hapiSessionId!, 'default')).not.toBeNull()
        expect(store.messages.getAllMessages(outcome.hapiSessionId!)).toHaveLength(2)
        expect(store.messages.getAllMessages(otherMachineSession)).toHaveLength(1)
    })
})
