import { describe, expect, it, vi } from 'vitest'
import { CHUNK_RELOAD_WINDOW_MS, importWithReload, reloadOnceAfterChunkError } from './lazyWithReload'

function memoryStorage() {
    const values = new Map<string, string>()
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value) },
    }
}

describe('reloadOnceAfterChunkError', () => {
    it('lädt beim ersten Fehler neu und im Zeitfenster nicht noch einmal', () => {
        const storage = memoryStorage()
        const reload = vi.fn()
        let now = 1_000_000

        expect(reloadOnceAfterChunkError({ storage, reload, now: () => now })).toBe(true)
        now += CHUNK_RELOAD_WINDOW_MS - 1
        expect(reloadOnceAfterChunkError({ storage, reload, now: () => now })).toBe(false)
        expect(reload).toHaveBeenCalledTimes(1)

        now += 2
        expect(reloadOnceAfterChunkError({ storage, reload, now: () => now })).toBe(true)
        expect(reload).toHaveBeenCalledTimes(2)
    })

    it('lädt ohne Speicher nicht neu, damit keine Schleife entsteht', () => {
        const reload = vi.fn()
        expect(reloadOnceAfterChunkError({ storage: null, reload })).toBe(false)
        expect(reload).not.toHaveBeenCalled()
    })
})

describe('importWithReload', () => {
    it('reicht ein erfolgreiches Modul unverändert durch', async () => {
        const module = { default: 'ok' }
        const reload = vi.fn()
        await expect(importWithReload(async () => module, { storage: memoryStorage(), reload })()).resolves.toBe(module)
        expect(reload).not.toHaveBeenCalled()
    })

    it('lädt bei einem fehlenden Chunk neu und lässt das Promise offen', async () => {
        const reload = vi.fn()
        const load = importWithReload(
            () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')),
            { storage: memoryStorage(), reload, now: () => 5_000_000 }
        )
        const settled = vi.fn()
        void load().then(settled, settled)
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(reload).toHaveBeenCalledTimes(1)
        expect(settled).not.toHaveBeenCalled()
    })

    it('wirft den Fehler, wenn gerade schon neu geladen wurde', async () => {
        const storage = memoryStorage()
        const reload = vi.fn()
        const error = new TypeError('Failed to fetch dynamically imported module')
        const load = importWithReload(() => Promise.reject(error), { storage, reload, now: () => 7_000_000 })
        void load()
        await new Promise((resolve) => setTimeout(resolve, 0))
        await expect(load()).rejects.toBe(error)
        expect(reload).toHaveBeenCalledTimes(1)
    })
})
