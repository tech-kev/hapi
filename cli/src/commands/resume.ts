import chalk from 'chalk'
import { existsSync } from 'node:fs'
import { getFlavorLabel, type LocalResumeTarget, type ResumableSession } from '@hapi/protocol'
import type {
    PermissionModeOf,
    Flavors
} from '@hapi/protocol/types'
import { ApiClient } from '@/api/api'
import { authAndSetupMachineIfNeeded } from '@/ui/auth'
import { initializeToken } from '@/ui/tokenInit'
import { maybeAutoStartServer } from '@/utils/autoStartServer'
import { getResumeSessionName } from '@/ui/ink/resumeSessionPickerState'
import type { CommandDefinition } from './types'

function formatSessionLine(session: ResumableSession, index: number): string {
    const name = getResumeSessionName(session)
    const state = session.active
        ? session.controlledByUser ? 'local' : 'remote'
        : 'inactive'
    return `${index + 1}. ${session.flavor.padEnd(8)} ${state.padEnd(8)} ${name}  ${session.directory}  ${session.sessionId}`
}

export async function selectResumableSession(sessions: ResumableSession[]): Promise<string> {
    const [{ default: React }, { render }, { ResumeSessionPicker }] = await Promise.all([
        import('react'), import('ink'), import('@/ui/ink/ResumeSessionPicker')
    ])
    return await new Promise<string>((resolve, reject) => {
        let settled = false
        const complete = (callback: () => void) => {
            if (settled) return
            settled = true
            instance.unmount()
            callback()
        }
        const instance = render(React.createElement(ResumeSessionPicker, {
            sessions,
            onSelect: (sessionId: string) => complete(() => resolve(sessionId)),
            onCancel: () => complete(() => reject(new Error('Selection cancelled')))
        }), {
            patchConsole: false,
            exitOnCtrlC: false
        })
    })
}

function assertTargetMachine(target: LocalResumeTarget, machineId: string): void {
    if (!target.machineId) {
        throw new Error('Session metadata missing machine id')
    }
    if (target.machineId !== machineId) {
        throw new Error(`Session belongs to another machine (${target.machineId})`)
    }
}

function assertDirectoryExists(target: LocalResumeTarget): void {
    if (!existsSync(target.directory)) {
        throw new Error(`Session directory does not exist: ${target.directory}`)
    }
}

function assertRunnableFlavor(target: LocalResumeTarget): void {
    if ((target.flavor as string) !== 'claude') {
        throw new Error(`${getFlavorLabel(target.flavor)} is not supported by this HAPI build (Claude Code only). The session history remains viewable read-only in the web UI.`)
    }
}

async function dispatchLocalResume(target: LocalResumeTarget): Promise<void> {
    assertRunnableFlavor(target)
    const { runClaude } = await import('@/claude/runClaude')
    await runClaude({
        existingSessionId: target.sessionId,
        workingDirectory: target.directory,
        resumeSessionId: target.agentSessionId,
        startedBy: 'terminal',
        permissionMode: target.permissionMode as PermissionModeOf<typeof Flavors.claude> | undefined,
        startingMode: 'local',
        model: target.model ?? undefined,
        effort: target.effort ?? undefined
    })
}

async function resolveSessionId(api: ApiClient, machineId: string, args: string[]): Promise<string> {
    const explicit = args[0]
    if (explicit) {
        return explicit
    }

    const sessions = await api.listResumableSessions(machineId)
    if (sessions.length === 0) {
        throw new Error('No resumable sessions found for this machine')
    }

    if (!process.stdin.isTTY) {
        for (const [index, session] of sessions.entries()) {
            console.log(formatSessionLine(session, index))
        }
        throw new Error('Run: hapi resume <session-id>')
    }

    return await selectResumableSession(sessions)
}

/**
 * Checks and control handoff shared by `hapi resume` and `hapi claude --resume`
 * before the local launcher reopens `target.sessionId`. Rejects targets that
 * cannot be reopened here; hands an active remote session over to this
 * terminal so only one process ever drives the conversation.
 */
export async function prepareLocalResume(api: ApiClient, target: LocalResumeTarget, machineId: string): Promise<void> {
    assertTargetMachine(target, machineId)
    assertDirectoryExists(target)

    // Reject removed agents BEFORE the handoff below so an active legacy
    // session is left running/readable rather than being stopped.
    assertRunnableFlavor(target)

    if (target.active && target.controlledByUser) {
        throw new Error(`Session is already controlled by a local terminal (/sessions/${target.sessionId})`)
    }

    if (target.active) {
        await api.handoffSessionToLocal(target.sessionId)
    } else {
        // An inactive row may carry a hub archive that existing-session
        // bootstrap refuses; the hub clears it for this intentional revive.
        await api.prepareSessionForLocalResume(target.sessionId)
    }
}

export const resumeCommand: CommandDefinition = {
    name: 'resume',
    requiresRuntimeAssets: true,
    run: async ({ commandArgs }) => {
        try {
            await initializeToken()
            await maybeAutoStartServer()
            const { machineId } = await authAndSetupMachineIfNeeded()
            const api = await ApiClient.create()
            const sessionId = await resolveSessionId(api, machineId, commandArgs)
            const target = await api.getLocalResumeTarget(sessionId)

            await prepareLocalResume(api, target, machineId)
            await dispatchLocalResume(target)
        } catch (error) {
            console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
            if (process.env.DEBUG) {
                console.error(error)
            }
            process.exit(1)
        }
    }
}
