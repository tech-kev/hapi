import { lstatSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { isProcessAlive } from '@/utils/process'

/**
 * SOF-180: Aufbewahrung der CLI- und Runner-Logs. Der Runner räumt beim Start
 * und danach einmal am Tag auf. Andere Dateien im Ordner bleiben unberührt.
 */
const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_RETENTION_DAYS = 14

// Muss zu `createTimestampForFilename` in logger.ts passen.
const LOG_FILE_PATTERN = /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-pid-(\d+)(-runner)?\.log$/

/** Tage aus `HAPI_LOG_RETENTION_DAYS`; 0 schaltet das Löschen ab, Ungültiges fällt auf 14 zurück. */
export function resolveLogRetentionDays(raw: string | undefined = process.env.HAPI_LOG_RETENTION_DAYS): number {
    if (raw === undefined || raw.trim() === '') return DEFAULT_RETENTION_DAYS
    const days = Number(raw)
    return Number.isFinite(days) && days >= 0 ? days : DEFAULT_RETENTION_DAYS
}

export type LogCleanupResult = { deleted: number; freedBytes: number }

/**
 * Löscht HAPI-Logs, in die seit `retentionDays` Tagen nichts geschrieben wurde.
 * Logs, deren Prozess noch lebt, bleiben: Eine lange stille Session schreibt
 * womöglich später weiter. Wirft nie.
 */
export function cleanupOldLogs(options: {
    logsDir: string
    retentionDays: number
    now?: number
    isAlive?: (pid: number) => boolean
}): LogCleanupResult {
    const result: LogCleanupResult = { deleted: 0, freedBytes: 0 }
    if (options.retentionDays <= 0) return result
    const cutoff = (options.now ?? Date.now()) - options.retentionDays * DAY_MS
    const isAlive = options.isAlive ?? isProcessAlive

    let files: string[]
    try {
        files = readdirSync(options.logsDir)
    } catch {
        return result
    }
    for (const file of files) {
        const match = LOG_FILE_PATTERN.exec(file)
        if (!match) continue
        const path = join(options.logsDir, file)
        try {
            const stats = lstatSync(path)
            if (!stats.isFile() || stats.mtimeMs >= cutoff || isAlive(Number(match[1]))) continue
            unlinkSync(path)
            result.deleted += 1
            result.freedBytes += stats.size
        } catch {
            // Datei schon weg oder nicht löschbar: mit der nächsten weitermachen.
        }
    }
    return result
}

/** Räumt sofort und danach täglich auf. Gibt eine Funktion zum Beenden zurück. */
export function startLogRetention(options: {
    logsDir: string
    log: (message: string) => void
}): () => void {
    const retentionDays = resolveLogRetentionDays()
    const run = () => {
        const { deleted, freedBytes } = cleanupOldLogs({ logsDir: options.logsDir, retentionDays })
        if (deleted > 0) {
            options.log(`[LOG RETENTION] Deleted ${deleted} log files older than ${retentionDays} days (${Math.round(freedBytes / 1024)} KB)`)
        }
    }
    run()
    const timer = setInterval(run, DAY_MS)
    timer.unref()
    return () => clearInterval(timer)
}
