import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine } from './syncEngine'
import { RpcGateway } from './rpcGateway'

const io = { of: () => ({ to: () => ({ emit: () => {} }) }) }
let engine: SyncEngine
let abort: ReturnType<typeof spyOn<RpcGateway, 'abortSession'>>

async function createEngine(settings: Record<string, unknown> | null) {
    engine = new SyncEngine(new Store(':memory:'), io as never, new RpcRegistry(), { broadcast() {} } as never)
    const dataDir = await mkdtemp(join(tmpdir(), 'hapi-abort-queue-'))
    if (settings) {
        await writeFile(join(dataDir, 'settings.json'), JSON.stringify(settings))
    }
    engine.setSettingsDataDirForTests(dataDir)
    abort = spyOn(RpcGateway.prototype, 'abortSession').mockResolvedValue(undefined)
}

afterEach(() => {
    abort.mockRestore()
    engine.stop()
})

describe('abortSession passes the continue-queue setting (SOF-57)', () => {
    it('continues the queue by default', async () => {
        await createEngine(null)
        await engine.abortSession('s1')
        expect(abort).toHaveBeenCalledWith('s1', { continueQueue: true, timeoutMs: 8_000 })
    })

    it('keeps the queue waiting when the hub setting is off', async () => {
        await createEngine({ continueQueueAfterStop: false })
        await engine.abortSession('s1')
        expect(abort).toHaveBeenCalledWith('s1', { continueQueue: false, timeoutMs: 8_000 })
    })
})
