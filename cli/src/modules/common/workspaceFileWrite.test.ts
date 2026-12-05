import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UPLOAD_CHUNK_MAX_BYTES } from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { MachinePathPolicy } from '@/api/machinePathPolicy'
import { registerWorkspaceFileHandlers } from './workspaceFileHandlers'
import { parseRelativeSegments } from './workspaceFileWrite'

vi.mock('node:fs/promises', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs/promises')>()
    return { ...fs, link: vi.fn(fs.link) }
})

async function call(rpc: RpcHandlerManager, method: string, params: unknown): Promise<Record<string, unknown>> {
    const response = await rpc.handleRequest({ method: `machine-test:${method}`, params: JSON.stringify(params) })
    return JSON.parse(response) as Record<string, unknown>
}

const b64 = (text: string) => Buffer.from(text).toString('base64')
const UPLOAD_ID = 'upload-0001'

describe('parseRelativeSegments', () => {
    it.each([
        ['', true, []],
        ['src', true, ['src']],
        ['src/nested', true, ['src', 'nested']],
        ['', false, null],
        ['/etc', true, null],
        ['..', true, null],
        ['src/..', true, null],
        ['src/../..', true, null],
        ['./src', true, null],
        ['src//nested', true, null],
        ['src/', true, null],
        ['src\\..\\..', true, null],
        ['src/\0', true, null],
        [42, true, null],
    ] as const)('parses %j (allowEmpty=%s)', (raw, allowEmpty, expected) => {
        expect(parseRelativeSegments(raw, allowEmpty)).toEqual(expected)
    })
})

describe('workspace upload/delete RPC handlers', () => {
    let base: string
    let root: string
    let outside: string
    let rpc: RpcHandlerManager

    beforeEach(async () => {
        base = await mkdtemp(join(tmpdir(), 'hapi-workspace-write-'))
        root = join(base, 'workspace')
        outside = join(base, 'outside')
        await mkdir(join(root, 'src', 'nested'), { recursive: true })
        await mkdir(outside)
        await writeFile(join(root, 'src', 'a.txt'), 'old')
        await writeFile(join(outside, 'secret.txt'), 'keep')
        rpc = new RpcHandlerManager({ scopePrefix: 'machine-test' })
        registerWorkspaceFileHandlers(rpc, new MachinePathPolicy({ workspaceRoots: [base] }))
    })

    afterEach(async () => {
        vi.unstubAllEnvs()
        await rm(base, { recursive: true, force: true })
    })

    async function writeChunk(name: string, offset: number, text: string, options: {
        final?: boolean; overwrite?: boolean; uploadId?: string; dir?: string
    } = {}) {
        return await call(rpc, RPC_METHODS.WorkspaceWriteFile, {
            cwd: root, dir: '', name, uploadId: UPLOAD_ID, offset, content: b64(text), ...options,
        })
    }

    async function remove(path: unknown, cwd: string = root) {
        return await call(rpc, RPC_METHODS.WorkspaceDeletePath, { cwd, path })
    }

    async function stagingPath(dir: string = root) {
        const names = (await readdir(dir)).filter(name => name.startsWith('.hapi-upload-'))
        expect(names).toHaveLength(1)
        return join(dir, names[0]!)
    }

    it('registers the write and delete handlers', () => {
        expect(rpc.hasHandler(RPC_METHODS.WorkspaceWriteFile)).toBe(true)
        expect(rpc.hasHandler(RPC_METHODS.WorkspaceDeletePath)).toBe(true)
    })

    describe('upload', () => {
        it('writes a chunked upload into the requested folder and cleans up the staging file', async () => {
            expect(await writeChunk('new.txt', 0, 'hello ', { dir: 'src' })).toMatchObject({ success: true, size: 6 })
            const part = await stagingPath(join(root, 'src'))
            expect((await lstat(part)).mode & 0o777).toBe(0o600)
            expect(await writeChunk('new.txt', 6, 'world', { dir: 'src', final: true }))
                .toMatchObject({ success: true, size: 11, path: 'src/new.txt' })
            expect(await readFile(join(root, 'src', 'new.txt'), 'utf8')).toBe('hello world')
            expect((await readdir(join(root, 'src'))).filter((name) => name.includes('hapi-upload'))).toEqual([])
        })

        it.skipIf(process.platform === 'win32')('publishes a new file with the umask mode, not the private staging mode', async () => {
            expect(await writeChunk('fresh.txt', 0, 'x', { final: true })).toMatchObject({ success: true })
            const expected = 0o666 & ~process.umask()
            expect((await lstat(join(root, 'fresh.txt'))).mode & 0o777).toBe(expected)
        })

        it('writes empty files and uploads to the workspace root', async () => {
            expect(await writeChunk('empty.txt', 0, '', { final: true })).toMatchObject({ success: true, size: 0, path: 'empty.txt' })
            expect(await readFile(join(root, 'empty.txt'), 'utf8')).toBe('')
        })

        it('uploads into nested folders', async () => {
            expect(await writeChunk('deep.txt', 0, 'x', { dir: 'src/nested', final: true }))
                .toMatchObject({ success: true, path: 'src/nested/deep.txt' })
        })

        it('reports an existing file unless overwrite is set', async () => {
            expect(await writeChunk('a.txt', 0, 'new', { dir: 'src', final: true })).toMatchObject({ success: false, code: 'exists' })
            expect(await readFile(join(root, 'src', 'a.txt'), 'utf8')).toBe('old')
            expect(await writeChunk('a.txt', 0, 'new', { dir: 'src', final: true, overwrite: true })).toMatchObject({ success: true })
            expect(await readFile(join(root, 'src', 'a.txt'), 'utf8')).toBe('new')
        })

        it('reports a file that appeared while uploading and keeps it', async () => {
            expect(await writeChunk('late.txt', 0, 'mine')).toMatchObject({ success: true })
            await writeFile(join(root, 'late.txt'), 'theirs')
            expect(await writeChunk('late.txt', 4, '', { final: true })).toMatchObject({ success: false, code: 'exists' })
            expect(await readFile(join(root, 'late.txt'), 'utf8')).toBe('theirs')
            expect((await readdir(root)).filter((name) => name.includes('hapi-upload'))).toEqual([])
        })

        it.skipIf(process.platform === 'win32')('preserves the permission bits of a replaced file', async () => {
            const target = join(root, 'script')
            for (const mode of [0o600, 0o751]) {
                await writeFile(target, 'previous')
                await chmod(target, mode)
                expect(await writeChunk('script', 0, 'fir', { overwrite: true })).toMatchObject({ success: true })
                expect((await lstat(await stagingPath())).mode & 0o777).toBe(0o600)
                expect(await writeChunk('script', 3, 'st', { final: true, overwrite: true })).toMatchObject({ success: true })
                expect((await lstat(target)).mode & 0o777).toBe(mode)
                expect(await readFile(target, 'utf8')).toBe('first')
            }
        })

        it('rejects out-of-order chunks and supports abort', async () => {
            expect(await writeChunk('big.bin', 0, '1234', { dir: 'src' })).toMatchObject({ success: true })
            expect(await writeChunk('big.bin', 8, '5678', { dir: 'src' })).toMatchObject({ success: false })
            expect(await call(rpc, RPC_METHODS.WorkspaceWriteFile, {
                cwd: root, dir: 'src', name: 'big.bin', uploadId: UPLOAD_ID, abort: true,
            })).toMatchObject({ success: true })
            expect((await readdir(join(root, 'src'))).sort()).toEqual(['a.txt', 'nested'])
        })

        it('refuses a later chunk without a started upload', async () => {
            expect(await writeChunk('x.txt', 3, 'abc', { final: true })).toMatchObject({ success: false })
            expect(await readdir(root)).toEqual(['src'])
        })

        it.each([
            ['a name with a separator', { dir: 'src', name: '../escape.txt' }],
            ['a dot-dot name', { dir: 'src', name: '..' }],
            ['a dot name', { dir: 'src', name: '.' }],
            ['a backslash name', { dir: '', name: '..\\escape.txt' }],
            ['a NUL byte in the name', { dir: '', name: 'a\0b' }],
            ['an over-long name', { dir: '', name: 'x'.repeat(256) }],
            ['a staging-file name', { dir: '', name: '.hapi-upload-abc' }],
            ['a dot-dot folder outside the workspace', { dir: '../outside', name: 'x.txt' }],
            ['a dot-dot folder that stays inside', { dir: 'src/../src', name: 'x.txt' }],
            ['a dot folder', { dir: './src', name: 'x.txt' }],
            ['an absolute folder outside the workspace', { dir: '<outside>', name: 'x.txt' }],
            ['an absolute folder inside the workspace', { dir: '<root-src>', name: 'x.txt' }],
            ['a missing folder', { dir: 'missing', name: 'x.txt' }],
            ['a file as folder', { dir: 'src/a.txt', name: 'x.txt' }],
            ['an empty folder segment', { dir: 'src//nested', name: 'x.txt' }],
        ])('refuses uploads with %s', async (_label, target) => {
            const dir = target.dir === '<outside>' ? outside : target.dir === '<root-src>' ? join(root, 'src') : target.dir
            const result = await call(rpc, RPC_METHODS.WorkspaceWriteFile, {
                cwd: root, ...target, dir, uploadId: UPLOAD_ID, content: b64('x'), offset: 0, final: true,
            })
            expect(result.success).toBe(false)
            expect(await readdir(outside)).toEqual(['secret.txt'])
            expect((await readdir(join(root, 'src'))).sort()).toEqual(['a.txt', 'nested'])
        })

        it.each(['short', 'bad id!!', 'x'.repeat(65), undefined])('refuses the upload id %j', async (uploadId) => {
            expect(await writeChunk('x.txt', 0, 'x', { final: true, uploadId: uploadId as string })).toMatchObject({ success: false })
            expect(await readdir(root)).toEqual(['src'])
        })

        it.each([-1, 1.5, '0', null])('refuses the offset %j', async (offset) => {
            const result = await call(rpc, RPC_METHODS.WorkspaceWriteFile, {
                cwd: root, dir: '', name: 'x.txt', uploadId: UPLOAD_ID, content: b64('x'), offset, final: true,
            })
            expect(result).toMatchObject({ success: false, error: 'Invalid offset' })
        })

        it('refuses uploads through a symlinked folder that leaves the workspace', async () => {
            await symlink(outside, join(root, 'link-out'))
            expect(await writeChunk('x.txt', 0, 'x', { dir: 'link-out', final: true })).toMatchObject({ success: false })
            expect(await writeChunk('x.txt', 0, 'x', { dir: 'link-out/sub', final: true })).toMatchObject({ success: false })
            expect(await readdir(outside)).toEqual(['secret.txt'])
        })

        it('refuses uploads through a symlinked folder even when it points inside the workspace', async () => {
            await symlink(join(root, 'src'), join(root, 'link-in'))
            expect(await writeChunk('x.txt', 0, 'x', { dir: 'link-in', final: true }))
                .toMatchObject({ success: false, error: 'Symlinks are not allowed' })
            expect(await writeChunk('x.txt', 0, 'x', { dir: 'link-in/nested', final: true })).toMatchObject({ success: false })
            expect((await readdir(join(root, 'src'))).sort()).toEqual(['a.txt', 'nested'])
        })

        it('refuses to publish when a folder was swapped for a symlink mid-upload', async () => {
            expect(await writeChunk('x.txt', 0, 'abc', { dir: 'src/nested' })).toMatchObject({ success: true })
            await rename(join(root, 'src', 'nested'), join(root, 'src', 'moved'))
            await symlink(outside, join(root, 'src', 'nested'))
            expect(await writeChunk('x.txt', 3, '', { dir: 'src/nested', final: true })).toMatchObject({ success: false })
            expect(await readdir(outside)).toEqual(['secret.txt'])
        })

        it('refuses to replace a symlink target even with overwrite and leaves its referent untouched', async () => {
            const target = join(root, 'config')
            const referent = join(outside, 'secret.txt')
            await symlink(referent, target)
            expect(await writeChunk('config', 0, 'new', { final: true })).toMatchObject({ success: false, code: 'not_regular' })
            expect(await writeChunk('config', 0, 'new', { final: true, overwrite: true })).toMatchObject({ success: false, code: 'not_regular' })
            expect((await lstat(target)).isSymbolicLink()).toBe(true)
            expect(await readFile(referent, 'utf8')).toBe('keep')
            expect((await readdir(root)).filter((name) => name.includes('hapi-upload'))).toEqual([])
        })

        it('refuses to replace a symlink that appeared during the upload', async () => {
            expect(await writeChunk('config', 0, 'new')).toMatchObject({ success: true })
            await symlink(join(outside, 'secret.txt'), join(root, 'config'))
            expect(await writeChunk('config', 3, '', { final: true, overwrite: true })).toMatchObject({ success: false, code: 'not_regular' })
            expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('keep')
        })

        it('refuses to replace a folder even with overwrite', async () => {
            expect(await writeChunk('nested', 0, 'x', { dir: 'src', final: true, overwrite: true })).toMatchObject({ success: false })
            expect((await lstat(join(root, 'src', 'nested'))).isDirectory()).toBe(true)
        })

        it('never opens an existing staging entry on a new upload', async () => {
            expect(await writeChunk('config', 0, 'one')).toMatchObject({ success: true })
            const part = await stagingPath()
            await call(rpc, RPC_METHODS.WorkspaceWriteFile, { cwd: root, name: 'config', uploadId: UPLOAD_ID, abort: true })
            await symlink(join(outside, 'secret.txt'), part)
            expect(await writeChunk('config', 0, 'fresh', { final: true })).toMatchObject({ success: false })
            expect((await lstat(part)).isSymbolicLink()).toBe(true)
            expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('keep')
            await expect(lstat(join(root, 'config'))).rejects.toMatchObject({ code: 'ENOENT' })
        })

        it.each(['symlink', 'file'])('refuses a staging entry replaced by a different %s between chunks', async (kind) => {
            expect(await writeChunk('config', 0, 'one')).toMatchObject({ success: true })
            const part = await stagingPath()
            await rename(part, join(root, 'original'))
            if (kind === 'symlink') await symlink(join(outside, 'secret.txt'), part)
            else await writeFile(part, 'two')
            expect(await writeChunk('config', 3, '!', { final: true })).toMatchObject({ success: false })
            expect(await readFile(part, 'utf8')).toBe(kind === 'symlink' ? 'keep' : 'two')
            await expect(lstat(join(root, 'config'))).rejects.toMatchObject({ code: 'ENOENT' })
        })

        it('lets exactly one concurrent upload publish a new name', async () => {
            const ids = ['upload-first', 'upload-second']
            for (const uploadId of ids) {
                expect(await writeChunk('race', 0, uploadId, { uploadId })).toMatchObject({ success: true })
            }
            const results = await Promise.all(ids.map(uploadId =>
                writeChunk('race', uploadId.length, '!', { uploadId, final: true })))
            expect(results.filter(result => result.success)).toHaveLength(1)
            expect(results.filter(result => result.code === 'exists')).toHaveLength(1)
            const winner = ids[results.findIndex(result => result.success)]
            expect(await readFile(join(root, 'race'), 'utf8')).toBe(winner + '!')
            expect((await readdir(root)).sort()).toEqual(['race', 'src'])
        })

        it('accepts a given offset only once when two chunks arrive together', async () => {
            vi.stubEnv('HAPI_MAX_UPLOAD_BYTES', '5')
            expect(await writeChunk('overlap', 0, '123')).toMatchObject({ success: true })
            const results = await Promise.all(['45', 'ab'].map(text => writeChunk('overlap', 3, text)))
            expect(results.filter(result => result.success)).toHaveLength(1)
            expect(await writeChunk('overlap', 5, '', { final: true })).toMatchObject({ success: true, size: 5 })
            expect((await readFile(join(root, 'overlap'))).byteLength).toBe(5)
        })

        it('refuses to publish without hard links instead of exposing a partial copy', async () => {
            vi.mocked(link).mockRejectedValueOnce(Object.assign(new Error('Unsupported'), { code: 'ENOTSUP' }))
            expect(await writeChunk('fallback', 0, 'copied', { final: true })).toMatchObject({
                success: false,
                error: expect.stringMatching(/hard links/),
            })
            expect((await readdir(root)).sort()).toEqual(['src'])
        })

        it('enforces the configured limit across chunks and removes an oversized part', async () => {
            vi.stubEnv('HAPI_MAX_UPLOAD_BYTES', '5')
            expect(await writeChunk('exact', 0, '123')).toMatchObject({ success: true })
            expect(await writeChunk('exact', 3, '45', { final: true })).toMatchObject({ success: true, size: 5 })
            expect(await writeChunk('large', 0, '123')).toMatchObject({ success: true })
            expect(await writeChunk('large', 3, '456', { final: true })).toMatchObject({ success: false, error: expect.stringMatching(/size/) })
            expect((await readdir(root)).sort()).toEqual(['exact', 'src'])
        })

        it('refuses a chunk above the chunk limit', async () => {
            const result = await call(rpc, RPC_METHODS.WorkspaceWriteFile, {
                cwd: root, dir: '', name: 'huge', uploadId: UPLOAD_ID, offset: 0,
                content: Buffer.alloc(UPLOAD_CHUNK_MAX_BYTES + 1).toString('base64'),
            })
            expect(result).toMatchObject({ success: false, error: 'Chunk too large' })
            expect(await readdir(root)).toEqual(['src'])
        })

        it('accepts a 255-byte destination name', async () => {
            const name = 'x'.repeat(255)
            expect(await writeChunk(name, 0, 'ok', { final: true })).toMatchObject({ success: true, path: name })
            expect(await readFile(join(root, name), 'utf8')).toBe('ok')
        })

        it('refuses a session workspace outside the workspace roots', async () => {
            const result = await call(rpc, RPC_METHODS.WorkspaceWriteFile, {
                cwd: tmpdir(), dir: '', name: 'x.txt', uploadId: UPLOAD_ID, content: b64('x'), offset: 0, final: true,
            })
            expect(result).toMatchObject({ success: false, error: 'Path is outside workspace roots' })
        })

        it('never treats the filesystem root as a workspace, even without workspace roots', async () => {
            const open = new RpcHandlerManager({ scopePrefix: 'machine-test' })
            registerWorkspaceFileHandlers(open, new MachinePathPolicy({ workspaceRoots: [] }))
            const upload = await call(open, RPC_METHODS.WorkspaceWriteFile, {
                cwd: '/', dir: 'tmp', name: 'hapi-should-not-exist', uploadId: UPLOAD_ID, content: '', offset: 0, final: true,
            })
            expect(upload).toMatchObject({ success: false, error: 'The filesystem root cannot be modified' })
            const deleted = await call(open, RPC_METHODS.WorkspaceDeletePath, { cwd: '/', path: 'tmp/whatever' })
            expect(deleted).toMatchObject({ success: false, error: 'The filesystem root cannot be modified' })
        })
    })

    describe('delete', () => {
        it('deletes a regular file', async () => {
            expect(await remove('src/a.txt')).toEqual({ success: true })
            await expect(lstat(join(root, 'src', 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
        })

        it('refuses folders', async () => {
            expect(await remove('src/nested')).toMatchObject({ success: false, code: 'not_regular' })
            expect(await remove('src')).toMatchObject({ success: false, code: 'not_regular' })
            expect((await lstat(join(root, 'src', 'nested'))).isDirectory()).toBe(true)
        })

        it('refuses a symlink entry and keeps both the link and its target', async () => {
            await symlink(join(outside, 'secret.txt'), join(root, 'link-file'))
            expect(await remove('link-file')).toMatchObject({ success: false, code: 'not_regular' })
            expect((await lstat(join(root, 'link-file'))).isSymbolicLink()).toBe(true)
            expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('keep')
        })

        it('refuses paths through a symlinked folder, inside or outside the workspace', async () => {
            await symlink(outside, join(root, 'link-out'))
            await symlink(join(root, 'src'), join(root, 'link-in'))
            expect(await remove('link-out/secret.txt')).toMatchObject({ success: false, error: 'Symlinks are not allowed' })
            expect(await remove('link-in/a.txt')).toMatchObject({ success: false, error: 'Symlinks are not allowed' })
            expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('keep')
            expect(await readFile(join(root, 'src', 'a.txt'), 'utf8')).toBe('old')
        })

        it('reports a missing file', async () => {
            expect(await remove('src/missing.txt')).toMatchObject({ success: false, code: 'not_found' })
        })

        it.each([
            ['the workspace root', ''],
            ['the workspace root via dot', '.'],
            ['a trailing slash', 'src/a.txt/'],
            ['a dot-dot path outside the workspace', '../outside/secret.txt'],
            ['a dot-dot path that stays inside', 'src/../src/a.txt'],
            ['an absolute path outside the workspace', '<abs-outside>'],
            ['an absolute path inside the workspace', '<abs-inside>'],
            ['a non-string path', 42],
        ])('refuses to delete %s', async (_label, path) => {
            const target = path === '<abs-outside>'
                ? join(outside, 'secret.txt')
                : path === '<abs-inside>' ? join(root, 'src', 'a.txt') : path
            expect((await remove(target)).success).toBe(false)
            expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('keep')
            expect(await readFile(join(root, 'src', 'a.txt'), 'utf8')).toBe('old')
        })

        it('refuses a session workspace outside the workspace roots', async () => {
            expect(await remove('secret.txt', join(tmpdir()))).toMatchObject({ success: false })
        })
    })
})
