import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import {
    CREATABLE_AGENT_FLAVORS,
    type AgentAvailabilityEntry,
    type AgentAvailabilityResponse,
    type AgentFlavor,
} from '@hapi/protocol'
import { getDefaultClaudeCodePath } from '@/claude/sdk/utils'
import { resolveExecutable } from './agentLaunchCommand'

type LaunchEnvironment = Record<string, string | undefined>

type AgentLaunchSpec = {
    command: string
    args: string[]
}

function hasResolvableCommand(spec: AgentLaunchSpec, env: LaunchEnvironment): boolean {
    const executable = resolveExecutable(spec.command, {
        pathValue: env.PATH,
        pathExt: env.PATHEXT,
    })
    if (!executable) return false

    // Windows npm shims resolve to `node <absolute script.js>`.
    const script = spec.args[0]
    if (script && isAbsolute(script)) {
        try {
            return existsSync(script) && statSync(script).isFile()
        } catch {
            return false
        }
    }
    return true
}

export function getAgentAvailability(
    agent: AgentFlavor,
    env: LaunchEnvironment = process.env,
): AgentAvailabilityEntry {
    let spec: AgentLaunchSpec
    try {
        spec = { command: getDefaultClaudeCodePath(env), args: [] }
    } catch {
        // Claude's resolver throws when the default command is simply absent;
        // that is an installation miss, not malformed static configuration.
        return { agent, available: false, reason: 'not_found' }
    }
    if (hasResolvableCommand(spec, env)) {
        return { agent, available: true }
    }
    return { agent, available: false, reason: 'not_found' }
}

export function getAgentAvailabilityResponse(
    env: LaunchEnvironment = process.env,
): AgentAvailabilityResponse {
    return {
        agents: CREATABLE_AGENT_FLAVORS.map((agent) => getAgentAvailability(agent, env)),
    }
}

export function agentUnavailableMessage(entry: AgentAvailabilityEntry): string {
    const detail = entry.reason === 'invalid_configuration'
        ? 'has invalid runner configuration'
        : 'is not installed or is not on PATH'
    return `${entry.agent} ${detail}`
}
