import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { MachinePathPolicy } from '@/api/machinePathPolicy'
import { deleteMachineDirectory } from './deleteDirectory'

describe('deleteMachineDirectory', () => {
    let base: string
    let root: string

    beforeEach(async () => {
        base = realpathSync(await mkdtemp(join(tmpdir(), 'hapi-delete-dir-')))
        root = join(base, 'projekte')
        await mkdir(join(root, 'app', 'src'), { recursive: true })
        await writeFile(join(root, 'app', 'src', 'index.ts'), 'x')
    })

    afterEach(async () => {
        await rm(base, { recursive: true, force: true })
    })

    it('deletes a folder inside a workspace root with its content', async () => {
        const policy = new MachinePathPolicy({ workspaceRoots: [root] })
        expect(await deleteMachineDirectory(policy, { path: join(root, 'app') }, base)).toEqual({ success: true })
        await expect(stat(join(root, 'app'))).rejects.toThrow()
    })

    it('refuses the workspace root itself, paths outside it and symlinks', async () => {
        const policy = new MachinePathPolicy({ workspaceRoots: [root] })
        await mkdir(join(base, 'outside'))
        await symlink(join(base, 'outside'), join(root, 'link'))

        expect((await deleteMachineDirectory(policy, { path: root }, base)).success).toBe(false)
        expect((await deleteMachineDirectory(policy, { path: join(base, 'outside') }, base)).success).toBe(false)
        expect((await deleteMachineDirectory(policy, { path: join(root, 'link') }, base)).success).toBe(false)
        expect((await deleteMachineDirectory(policy, { path: 'relative/app' }, base)).success).toBe(false)
        await expect(stat(join(base, 'outside'))).resolves.toBeDefined()
        await expect(stat(root)).resolves.toBeDefined()
    })

    it('without workspace roots only allows folders inside the home directory', async () => {
        const policy = new MachinePathPolicy()
        expect((await deleteMachineDirectory(policy, { path: base }, base)).success).toBe(false)
        expect(await deleteMachineDirectory(policy, { path: join(root, 'app') }, base)).toEqual({ success: true })
    })
})
