import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanupOldLogs, resolveLogRetentionDays } from './logRetention'

const DAY_MS = 24 * 60 * 60 * 1000

describe('cleanupOldLogs (SOF-180)', () => {
    const now = Date.now()
    let dir: string

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'hapi-log-retention-'))
    })
    afterEach(() => {
        rmSync(dir, { recursive: true, force: true })
    })

    function add(name: string, ageDays: number): void {
        const path = join(dir, name)
        writeFileSync(path, 'x'.repeat(10))
        const time = new Date(now - ageDays * DAY_MS)
        utimesSync(path, time, time)
    }

    it('löscht nur alte HAPI-Logs beendeter Prozesse', () => {
        add('2026-12-01-10-00-00-pid-11.log', 15)
        add('2026-12-01-10-00-00-pid-12-runner.log', 20)
        add('2026-12-01-10-00-00-pid-13.log', 13)
        add('2026-12-01-10-00-00-pid-14.log', 30) // Prozess lebt noch
        add('notizen.log', 100)
        add('2026-12-01-10-00-00-pid-15.log.bak', 100)

        const result = cleanupOldLogs({ logsDir: dir, retentionDays: 14, now, isAlive: (pid) => pid === 14 })

        expect(result).toEqual({ deleted: 2, freedBytes: 20 })
        expect(readdirSync(dir).sort()).toEqual([
            '2026-12-01-10-00-00-pid-13.log',
            '2026-12-01-10-00-00-pid-14.log',
            '2026-12-01-10-00-00-pid-15.log.bak',
            'notizen.log'
        ])
    })

    it('fasst Ordner und Symlinks mit passendem Namen nicht an', () => {
        add('ziel.txt', 100)
        mkdirSync(join(dir, '2026-01-01-10-00-00-pid-21.log'))
        symlinkSync(join(dir, 'ziel.txt'), join(dir, '2026-01-01-10-00-00-pid-22.log'))

        expect(cleanupOldLogs({ logsDir: dir, retentionDays: 14, now: now + 365 * DAY_MS, isAlive: () => false }).deleted).toBe(0)
        expect(existsSync(join(dir, '2026-01-01-10-00-00-pid-22.log'))).toBe(true)
    })

    it('löscht bei 0 Tagen nichts und kommt mit einem fehlenden Ordner klar', () => {
        add('2026-12-01-10-00-00-pid-11.log', 500)
        expect(cleanupOldLogs({ logsDir: dir, retentionDays: 0, now, isAlive: () => false }).deleted).toBe(0)
        expect(cleanupOldLogs({ logsDir: join(dir, 'fehlt'), retentionDays: 14, now }).deleted).toBe(0)
    })
})

describe('resolveLogRetentionDays', () => {
    it('nimmt 14 Tage, wenn nichts oder Ungültiges gesetzt ist', () => {
        expect(resolveLogRetentionDays(undefined)).toBe(14)
        expect(resolveLogRetentionDays('')).toBe(14)
        expect(resolveLogRetentionDays('abc')).toBe(14)
        expect(resolveLogRetentionDays('-3')).toBe(14)
        expect(resolveLogRetentionDays('0')).toBe(0)
        expect(resolveLogRetentionDays('30')).toBe(30)
    })
})
