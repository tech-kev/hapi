import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gitEnv } from '@/utils/git'
import { runGitCommand } from './git'

// SOF-186: Datei- und Git-Ansicht müssen das Repo der Session zeigen, auch wenn
// HAPI mit gesetztem GIT_DIR gestartet wurde (z. B. aus einem Git-Hook).
describe('runGitCommand', () => {
    let root: string

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'hapi-git-handler-'))
        for (const name of ['mine', 'other']) {
            const dir = join(root, name)
            execFileSync('git', ['init', '-q', dir], { env: gitEnv() })
            execFileSync('git', ['symbolic-ref', 'HEAD', `refs/heads/${name}`], { cwd: dir, env: gitEnv() })
        }
    })

    afterEach(() => {
        vi.unstubAllEnvs()
        rmSync(root, { recursive: true, force: true })
    })

    it('ignoriert geerbte Repository-Variablen', async () => {
        vi.stubEnv('GIT_DIR', join(root, 'other', '.git'))
        vi.stubEnv('GIT_WORK_TREE', join(root, 'other'))

        const result = await runGitCommand(['symbolic-ref', '--short', 'HEAD'], join(root, 'mine'))

        expect(result.success).toBe(true)
        expect(result.stdout?.trim()).toBe('mine')
    })
})
