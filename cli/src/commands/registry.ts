import chalk from 'chalk'
import { getFlavorLabel } from '@hapi/protocol'
import type { CommandContext, CommandDefinition } from './types'

// This fork runs Claude Code only. The other agent commands are kept as
// tombstones so `hapi codex` etc. explain why they are gone instead of
// falling through to Claude argument parsing.
const REMOVED_AGENT_COMMANDS = ['agy', 'codex', 'copilot', 'cursor', 'dsh', 'gemini', 'grok', 'kimi', 'opencode', 'pi'] as const

function removedAgentCommand(name: string): CommandDefinition {
    return {
        name,
        requiresRuntimeAssets: false,
        run: async () => {
            console.error(
                chalk.red('Error:'),
                `${getFlavorLabel(name)} is not supported by this HAPI build (Claude Code only). Existing ${getFlavorLabel(name)} sessions remain viewable read-only in the web UI.`
            )
            process.exit(1)
        }
    }
}

const commandMap = new Map<string, () => Promise<CommandDefinition>>([
    ...REMOVED_AGENT_COMMANDS.map((name) => [name, async () => removedAgentCommand(name)] as const),
    ['auth', async () => (await import('./auth')).authCommand],
    ['claude', async () => (await import('./claude')).claudeCommand],
    ['connect', async () => (await import('./connect')).connectCommand],
    ['hub', async () => (await import('./hub')).hubCommand],
    ['server', async () => ({ ...(await import('./hub')).hubCommand, name: 'server' })],
    ['hook-forwarder', async () => (await import('./hookForwarder')).hookForwarderCommand],
    ['doctor', async () => (await import('./doctor')).doctorCommand],
    ['resume', async () => (await import('./resume')).resumeCommand],
    ['runner', async () => (await import('./runner')).runnerCommand],
    ['notify', async () => (await import('./notify')).notifyCommand],
    ['link-pr', async () => (await import('./linkPr')).linkPrCommand],
    ['ping-peer', async () => (await import('./pingPeer')).pingPeerCommand],
    ['inspect-peer', async () => (await import('./inspectPeer')).inspectPeerCommand],
    ['spawn-peer', async () => (await import('./spawnPeer')).spawnPeerCommand],
    ['set-mode', async () => (await import('./setMode')).setModeCommand],
    ['job', async () => (await import('./job')).jobCommand],
    ['usage', async () => (await import('./usage')).usageCommand]
])

export async function resolveCommand(args: string[]): Promise<{ command: CommandDefinition; context: CommandContext } | null> {
    const subcommand = args[0]
    const loadCommand = subcommand ? commandMap.get(subcommand) : undefined
    if (!loadCommand) return null
    const command = await loadCommand()

    return {
        command,
        context: {
            args,
            subcommand,
            commandArgs: args.slice(1)
        }
    }
}
