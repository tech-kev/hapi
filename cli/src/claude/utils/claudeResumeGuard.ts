import { existsSync, readFileSync } from 'node:fs'
import { getProjectPath } from './path'
import { findClaudeSessionFileSync } from './transcriptEntry'

/**
 * Resume-mismatch guard (upstream tiann/hapi#1933).
 *
 * When HAPI starts Claude with "resume A" and Claude reports a different id B
 * without a fork, /clear or rewind having been requested, B is usually a fresh,
 * empty transcript ("agent amnesia"). Adopting B as `metadata.claudeSessionId`
 * would burn the pointer to the last good transcript A, so the next resume
 * would continue the empty one.
 *
 * Modern Claude Code keeps the session id on `--resume` (a new id needs
 * `--fork-session`). Some versions rotated the id but copied the history into
 * the new transcript; that case is detected by shared message uuids and
 * accepted as a legitimate rotation.
 */

export type ResumeGuardDecision =
    | { action: 'adopt'; reason: 'no-guard' | 'same-id' | 'continued-transcript' }
    | { action: 'keep-previous'; requestedId: string; reportedId: string }

/** Message uuids of a Claude transcript (empty when it cannot be read). */
function readTranscriptUuids(file: string | null): Set<string> {
    const uuids = new Set<string>()
    if (!file || !existsSync(file)) return uuids
    let raw: string
    try {
        raw = readFileSync(file, 'utf-8')
    } catch {
        return uuids
    }
    for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        try {
            const entry = JSON.parse(line) as { uuid?: unknown }
            if (typeof entry.uuid === 'string') uuids.add(entry.uuid)
        } catch {
            // Partial trailing line while Claude is still writing.
        }
    }
    return uuids
}

function transcriptFile(sessionId: string, workingDirectory: string): string | null {
    try {
        return findClaudeSessionFileSync(sessionId, { projectDir: getProjectPath(workingDirectory) })
    } catch {
        return null
    }
}

/**
 * True when transcript `reportedId` carries over at least one message of
 * transcript `requestedId` (a history-preserving rotation).
 */
export function transcriptContinues(requestedId: string, reportedId: string, workingDirectory: string): boolean {
    const previous = readTranscriptUuids(transcriptFile(requestedId, workingDirectory))
    if (previous.size === 0) return false
    const next = readTranscriptUuids(transcriptFile(reportedId, workingDirectory))
    for (const uuid of next) {
        if (previous.has(uuid)) return true
    }
    return false
}

export function decideResumeGuard(opts: {
    requestedId: string | null
    reportedId: string
    workingDirectory: string
    continues?: (requestedId: string, reportedId: string, workingDirectory: string) => boolean
}): ResumeGuardDecision {
    const requested = opts.requestedId?.trim() || null
    if (!requested) return { action: 'adopt', reason: 'no-guard' }
    if (requested === opts.reportedId) return { action: 'adopt', reason: 'same-id' }
    const continues = opts.continues ?? transcriptContinues
    if (continues(requested, opts.reportedId, opts.workingDirectory)) {
        return { action: 'adopt', reason: 'continued-transcript' }
    }
    return { action: 'keep-previous', requestedId: requested, reportedId: opts.reportedId }
}

/** Visible session event text (German UI of this fork is not localized here; keep it short and factual). */
export function formatResumeMismatchMessage(requestedId: string, reportedId: string): string {
    return `Claude resume mismatch: requested ${requestedId}, but Claude started ${reportedId} without its history. ` +
        `HAPI keeps ${requestedId} as the resume target (the previous conversation is not lost). ` +
        `Turns in this process go to ${reportedId}; use Fork or /clear if a fresh conversation is intended.`
}
