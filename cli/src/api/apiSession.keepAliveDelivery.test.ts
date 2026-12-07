import { createServer, type Server as HttpServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { Server } from '../../../hub/node_modules/socket.io'
import type { Session } from './types'
import { configuration } from '@/configuration'
import { ApiSessionClient } from './apiSession'

// SOF-92: echtes socket.io-Paar, weil der Fehler im Transport lag. Ein
// volatile-Paket wird verworfen, solange der Transport noch einen früheren
// Emit schreibt, also für den Rest des Ticks. Beim Entnehmen eines Prompts
// gehen `messages-consumed` und thinking=true im selben Tick raus. Der Hub sah
// den Turn-Start nie, behielt sein Grace-Fenster für die gesendete Nachricht
// und ignorierte das thinking=false am Ende eines kurzen Turns oder von
// /clear: ~15 s Spinner.

function createSession(): Session {
    return {
        id: '22222222-2222-4222-8222-222222222222',
        namespace: 'default',
        seq: 0,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: null,
        metadataVersion: 0,
        agentState: { controlledByUser: false },
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 1,
        todos: [],
        model: null,
        modelReasoningEffort: null,
        effort: null,
        serviceTier: null,
        permissionMode: undefined,
        collaborationMode: undefined
    }
}

type Received = { event: string; data: any }

let httpServer: HttpServer | null = null
let ioServer: Server | null = null
let client: ApiSessionClient | null = null
const originalApiUrl = configuration.apiUrl

afterEach(async () => {
    client?.close()
    client = null
    ioServer?.close()
    ioServer = null
    if (httpServer?.listening) await new Promise<void>((resolve) => httpServer!.close(() => resolve()))
    httpServer = null
    configuration._setApiUrl(originalApiUrl)
})

async function connectClient(): Promise<Received[]> {
    httpServer = createServer()
    ioServer = new Server(httpServer, { path: '/socket.io/' })
    const received: Received[] = []
    ioServer.of('/cli').on('connection', (socket) => {
        socket.onAny((event: string, data: unknown) => received.push({ event, data }))
    })
    await new Promise<void>((resolve) => httpServer!.listen(0, '127.0.0.1', resolve))
    const { port } = httpServer.address() as { port: number }
    configuration._setApiUrl(`http://127.0.0.1:${port}`)

    client = new ApiSessionClient('test-token', createSession())
    // Der Connect-Handler meldet die Session mit einem eigenen session-alive an.
    await waitFor(() => received.some((entry) => entry.event === 'session-alive'))
    received.length = 0
    return received
}

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out')
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
}

describe('ApiSessionClient keepAlive delivery (SOF-92)', () => {
    it('delivers the thinking state reported in the same tick as messages-consumed', async () => {
        const received = await connectClient()

        // So entnimmt der Launcher einen Prompt (oder /clear) aus der Queue.
        client!.emitMessagesConsumed(['local-1'])
        client!.keepAlive(true, 'remote')

        await waitFor(() => received.some((entry) => entry.event === 'session-alive'))
        expect(received.map((entry) => entry.event)).toEqual(['messages-consumed', 'session-alive'])
        expect(received[1].data).toEqual(expect.objectContaining({ thinking: true, mode: 'remote' }))
    })

    it('delivers a busy-then-idle pair reported back to back, in order', async () => {
        const received = await connectClient()

        // Ein Befehl ohne Claude-Turn meldet beschäftigt und frei direkt nacheinander.
        client!.keepAlive(true, 'remote')
        client!.keepAlive(false, 'remote')

        await waitFor(() => received.filter((entry) => entry.event === 'session-alive').length === 2)
        expect(received.map((entry) => entry.data.thinking)).toEqual([true, false])
    })
})
