import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getClaudeInstructionsPath, readClaudeInstructions } from './claudeInstructions'

const dirs: string[] = []
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'hapi-claude-md-'))
    dirs.push(dir)
    return dir
}

describe('claudeInstructions (SOF-52)', () => {
    it('resolves ~/.claude/CLAUDE.md, or CLAUDE_CONFIG_DIR when set', () => {
        expect(getClaudeInstructionsPath({}, '/home/kevin')).toBe('/home/kevin/.claude/CLAUDE.md')
        expect(getClaudeInstructionsPath({ CLAUDE_CONFIG_DIR: '/etc/claude' }, '/home/kevin')).toBe('/etc/claude/CLAUDE.md')
    })

    it('returns the file content read only', async () => {
        const path = join(tempDir(), 'CLAUDE.md')
        writeFileSync(path, '# Sprache\n\nAntworte auf Deutsch.\n')
        expect(await readClaudeInstructions(path)).toEqual({
            success: true,
            path,
            content: '# Sprache\n\nAntworte auf Deutsch.\n'
        })
    })

    it('reports a missing file as no content, not as an error', async () => {
        const path = join(tempDir(), 'CLAUDE.md')
        expect(await readClaudeInstructions(path)).toEqual({ success: true, path, content: null })
    })

    it('fails for a path that is not a readable file', async () => {
        const dir = tempDir()
        const result = await readClaudeInstructions(dir)
        expect(result.success).toBe(false)
        expect(result.path).toBe(dir)
    })
})
