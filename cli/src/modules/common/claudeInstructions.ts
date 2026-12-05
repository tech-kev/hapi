import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ClaudeInstructionsResponse } from '@hapi/protocol/apiTypes'

/** More than any sensible instructions file; keeps the RPC reply small. */
const MAX_BYTES = 512 * 1024

/** Where Claude Code reads the user's global instructions from. */
export function getClaudeInstructionsPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
    const configDir = env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude')
    return join(configDir, 'CLAUDE.md')
}

/**
 * Reads the global ~/.claude/CLAUDE.md for the settings page (SOF-52). Read
 * only: the file is edited in a chat or a terminal, never through HAPI.
 * A missing file is not an error (`content: null`).
 */
export async function readClaudeInstructions(path: string = getClaudeInstructionsPath()): Promise<ClaudeInstructionsResponse> {
    try {
        const buffer = await readFile(path)
        const truncated = buffer.length > MAX_BYTES
        return {
            success: true,
            path,
            content: buffer.subarray(0, MAX_BYTES).toString('utf-8'),
            ...(truncated ? { truncated: true } : {})
        }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return { success: true, path, content: null }
        }
        return { success: false, path, error: error instanceof Error ? error.message : 'Failed to read the file' }
    }
}
