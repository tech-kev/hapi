import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Logger } from './logger'

// SOF-57 (upstream #2714): once a logger's file hits its byte cap, it must
// stop growing, however many more lines are logged.
describe('Logger size cap', () => {
    let scratchDir: string

    afterEach(() => {
        if (scratchDir) rmSync(scratchDir, { recursive: true, force: true })
    })

    it('stops growing the file once the byte cap is reached, however many more lines are logged', () => {
        scratchDir = mkdtempSync(join(tmpdir(), 'hapi-logger-test-'))
        const logFilePath = join(scratchDir, 'test.log')
        const cap = 500
        const logger = new Logger(logFilePath, cap)

        // Each line is well under the cap individually, but hundreds of
        // them (the exact failure mode in the incident) must not add up
        // past it.
        for (let i = 0; i < 500; i++) {
            logger.debug('spam line', { i })
        }

        const sizeAfterSpam = statSync(logFilePath).size
        expect(sizeAfterSpam).toBeGreaterThanOrEqual(cap)
        // Bounded: cap, plus at most one line already in flight when the cap
        // was crossed, plus exactly one sentinel line.
        expect(sizeAfterSpam).toBeLessThan(cap * 2 + 500)

        // Logging hundreds more after the cap must not grow the file further.
        for (let i = 0; i < 500; i++) {
            logger.debug('more spam after cap', { i })
        }
        expect(statSync(logFilePath).size).toBe(sizeAfterSpam)

        const contents = readFileSync(logFilePath, 'utf8')
        expect(contents).toContain(`${cap} byte log cap reached`)
        // The sentinel line itself is written exactly once.
        expect(contents.split('byte log cap reached').length - 1).toBe(1)
    })

    it('logs normally while under the cap', () => {
        scratchDir = mkdtempSync(join(tmpdir(), 'hapi-logger-test-'))
        const logFilePath = join(scratchDir, 'test.log')
        const logger = new Logger(logFilePath, 100 * 1024 * 1024)

        logger.debug('hello world')

        const contents = readFileSync(logFilePath, 'utf8')
        expect(contents).toContain('hello world')
        expect(contents).not.toContain('log cap reached')
    })

    it('keeps sending to the remote debug server after the local file cap is reached — the two are independent', async () => {
        scratchDir = mkdtempSync(join(tmpdir(), 'hapi-logger-test-'))
        const logFilePath = join(scratchDir, 'test.log')
        const fetchSpy = vi.fn(async () => ({ ok: true }))
        vi.stubGlobal('fetch', fetchSpy)
        process.env.DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING = '1'
        process.env.HAPI_API_URL = 'http://example.invalid'

        try {
            const logger = new Logger(logFilePath, 50)

            for (let i = 0; i < 20; i++) {
                logger.debug('line', { i })
            }
            // Flush the fire-and-forget sendToRemoteServer() microtasks.
            await Promise.resolve()
            await Promise.resolve()

            // The local file stopped growing well before 20 lines, but remote
            // sending — a disk-space-independent debug channel — must not be
            // cut off by the local cap.
            expect(fetchSpy).toHaveBeenCalledTimes(20)
        } finally {
            delete process.env.DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING
            delete process.env.HAPI_API_URL
            vi.unstubAllGlobals()
        }
    })
})

// SOF-129 (upstream #2809): without DEBUG, debugLargeJson must not write the
// formatted object, only the message line.
describe('Logger debugLargeJson', () => {
    let scratchDir: string
    const savedDebug = process.env.DEBUG

    afterEach(() => {
        if (scratchDir) rmSync(scratchDir, { recursive: true, force: true })
        if (savedDebug === undefined) delete process.env.DEBUG
        else process.env.DEBUG = savedDebug
    })

    it('logs only the message line without DEBUG', () => {
        delete process.env.DEBUG
        scratchDir = mkdtempSync(join(tmpdir(), 'hapi-logger-test-'))
        const logFilePath = join(scratchDir, 'test.log')
        const logger = new Logger(logFilePath, 100 * 1024 * 1024)

        logger.debugLargeJson('[test] big message', { payload: 'x'.repeat(50), nested: { marker: 'inner-field' } })

        const contents = readFileSync(logFilePath, 'utf8')
        expect(contents).toContain('[test] big message')
        expect(contents).not.toContain('inner-field')
    })

    it('logs the truncated object with DEBUG', () => {
        process.env.DEBUG = '1'
        scratchDir = mkdtempSync(join(tmpdir(), 'hapi-logger-test-'))
        const logFilePath = join(scratchDir, 'test.log')
        const logger = new Logger(logFilePath, 100 * 1024 * 1024)

        logger.debugLargeJson('[test] big message', { nested: { marker: 'inner-field' } })

        expect(readFileSync(logFilePath, 'utf8')).toContain('inner-field')
    })
})
