import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommandContext } from './types'

const { getCliArgsMock, resolveCommandMock, ensureLoopbackProxyBypassMock, isBunCompiledMock, ensureRuntimeAssetsMock, runMock } = vi.hoisted(() => ({
    getCliArgsMock: vi.fn<() => string[]>(),
    resolveCommandMock: vi.fn(),
    ensureLoopbackProxyBypassMock: vi.fn(),
    isBunCompiledMock: vi.fn(() => false),
    ensureRuntimeAssetsMock: vi.fn(async () => {}),
    runMock: vi.fn<(_: CommandContext) => Promise<void>>(async () => {})
}))

vi.mock('@/utils/cliArgs', () => ({ getCliArgs: getCliArgsMock }))
vi.mock('./registry', () => ({ resolveCommand: resolveCommandMock }))
vi.mock('@/runtime/assets', () => ({ ensureRuntimeAssets: ensureRuntimeAssetsMock }))
vi.mock('@/projectPath', () => ({ isBunCompiled: isBunCompiledMock }))
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }))
vi.mock('@/utils/proxyEnv', () => ({ ensureLoopbackProxyBypass: ensureLoopbackProxyBypassMock }))

import { runCli } from './runCli'

describe('CLI entrypoint', () => {
    const originalStdinTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    const originalStdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
    const originalExitCode = process.exitCode

    beforeEach(() => {
        vi.clearAllMocks()
        process.exitCode = undefined
        Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true })
        Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true })
        vi.spyOn(console, 'log').mockImplementation(() => {})
        vi.spyOn(console, 'error').mockImplementation(() => {})
        resolveCommandMock.mockImplementation(async (args: string[]) => ({
            command: { name: args[0], requiresRuntimeAssets: args[0] !== 'pi', run: runMock },
            context: { args, subcommand: args[0], commandArgs: args.slice(1) }
        }))
    })

    afterEach(() => {
        for (const [stream, descriptor] of [
            [process.stdin, originalStdinTTY], [process.stdout, originalStdoutTTY]
        ] as const) {
            if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor)
            else Reflect.deleteProperty(stream, 'isTTY')
        }
        process.exitCode = originalExitCode
        vi.restoreAllMocks()
    })

    it.each(['--help', '-h', 'help', '--version', '-v'])('handles top-level %s without session initialization', async (arg) => {
        getCliArgsMock.mockReturnValue([arg])
        await runCli()

        const output = vi.mocked(console.log).mock.calls.flat().join('\n')
        expect(output).toContain(arg === '-v' || arg === '--version' ? 'hapi version:' : 'HAPI - Claude Code with remote control')
        expect(output).not.toContain('Claude Code Options')
        expect(resolveCommandMock).not.toHaveBeenCalled()
        expect(ensureRuntimeAssetsMock).not.toHaveBeenCalled()
        expect(runMock).not.toHaveBeenCalled()
    })

    it('starts Claude when no arguments are given', async () => {
        getCliArgsMock.mockReturnValue([])
        resolveCommandMock.mockImplementation(async (args: string[]) => ({
            command: { name: args[0], requiresRuntimeAssets: true, run: runMock },
            context: { args, subcommand: args[0], commandArgs: args.slice(1) }
        }))
        await runCli()

        expect(runMock).toHaveBeenCalledWith({ args: ['claude'], subcommand: 'claude', commandArgs: [] })
        expect(ensureRuntimeAssetsMock).toHaveBeenCalledOnce()
    })

    it.each(['--help', '-h', '--version', '-v'])('leaves agent %s arguments to the adapter', async (flag) => {
        const args = ['claude', flag, '--', '--help', 'a prompt']
        getCliArgsMock.mockReturnValue(args)
        await runCli()

        expect(runMock).toHaveBeenCalledWith({ args, subcommand: 'claude', commandArgs: args.slice(1) })
        expect(console.log).not.toHaveBeenCalled()
    })

    it('finishes loading the command before preparing its runtime and running it', async () => {
        const order: string[] = []
        const originalDev = process.env.DEV
        const args = ['claude']
        getCliArgsMock.mockReturnValue(args)
        process.env.DEV = 'true'
        resolveCommandMock.mockImplementationOnce(async () => {
            await Promise.resolve()
            expect(process.env.DEV).toBe('true')
            order.push('command')
            return {
                command: { name: 'claude', requiresRuntimeAssets: true, run: runMock },
                context: { args, subcommand: 'claude', commandArgs: [] }
            }
        })
        ensureLoopbackProxyBypassMock.mockImplementationOnce(() => { order.push('proxy') })
        isBunCompiledMock.mockImplementationOnce(() => {
            order.push('compiled')
            return true
        })
        ensureRuntimeAssetsMock.mockImplementationOnce(async () => {
            expect(process.env.DEV).toBe('false')
            order.push('assets')
        })
        runMock.mockImplementationOnce(async () => { order.push('run') })

        try {
            await runCli()
            expect(order).toEqual(['command', 'proxy', 'compiled', 'assets', 'run'])
        } finally {
            if (originalDev === undefined) delete process.env.DEV
            else process.env.DEV = originalDev
            resolveCommandMock.mockReset()
            ensureLoopbackProxyBypassMock.mockReset()
            isBunCompiledMock.mockReset()
            ensureRuntimeAssetsMock.mockReset()
            runMock.mockReset()
        }
    })

    it.each(['unknown', '--yolo', '--resume', 'a prompt'])('rejects %s instead of starting Claude', async (arg) => {
        getCliArgsMock.mockReturnValue([arg])
        resolveCommandMock.mockResolvedValue(null)
        await runCli()

        expect(process.exitCode).toBe(1)
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining('hapi --help'))
        expect(runMock).not.toHaveBeenCalled()
        expect(ensureRuntimeAssetsMock).not.toHaveBeenCalled()
    })
})
