import chalk from 'chalk'
import { initializeToken } from '@/ui/tokenInit'
import { SessionJobError, exitCodeForSessionJobError } from '@/modules/sessionJob/sessionJob'
import {
    SESSION_TASK_GATE,
    buildCreateTaskRequest,
    createSessionTask,
    deleteSessionTask,
    formatTaskLine,
    listSessionTasks
} from '@/modules/sessionTask/sessionTask'
import type { CommandDefinition } from './types'

export type ParsedTaskArgs = {
    help: boolean
    action?: 'add' | 'list' | 'rm'
    sessionIdPrefix?: string
    taskId?: string
    text?: string
    at?: string
    every?: string
    times?: number
}

function showHelp(): void {
    console.log(`
${chalk.bold('hapi task')} - Durable reminders and scheduled prompts on a session (SOF-165)

${SESSION_TASK_GATE}

${chalk.bold('Usage:')}
  hapi task add <session> --at <time> --text <prompt>            one-shot reminder
  hapi task add <session> --every <interval> [--at <time>] [--times N] --text <prompt>
  hapi task list <session>
  hapi task rm <session> <task-id>

  <time>      +3d, 2h, 90m (from now), 2026-12-27T09:00 (local time) or epoch ms
  <interval>  1m to 30d, e.g. 1d, 12h, 90m
  <session>   use "$HAPI_SESSION_ID" for the current session

The tasks show up in the session's task bar, where they can be edited or deleted.
`)
}

function takeValue(args: string[], index: number, flag: string): string {
    const value = args[index + 1]
    if (value === undefined || value.startsWith('--')) {
        throw new SessionJobError('bad_args', `${flag} requires a value`)
    }
    return value
}

export function parseTaskArgs(args: string[]): ParsedTaskArgs {
    const parsed: ParsedTaskArgs = { help: false }
    const positional: string[] = []
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]!
        switch (arg) {
            case '-h':
            case '--help':
                parsed.help = true
                break
            case '--text':
                parsed.text = takeValue(args, i++, arg)
                break
            case '--at':
                parsed.at = takeValue(args, i++, arg)
                break
            case '--every':
                parsed.every = takeValue(args, i++, arg)
                break
            case '--times': {
                const raw = takeValue(args, i++, arg)
                if (!/^\d+$/.test(raw)) throw new SessionJobError('bad_args', '--times must be a whole number')
                parsed.times = Number(raw)
                break
            }
            default:
                if (arg.startsWith('--')) throw new SessionJobError('bad_args', `unexpected flag: ${arg}`)
                positional.push(arg)
        }
    }
    const [action, sessionIdPrefix, taskId, ...rest] = positional
    if (action !== undefined) {
        if (action !== 'add' && action !== 'list' && action !== 'rm') {
            throw new SessionJobError('bad_args', `unknown action '${action}'; use add, list or rm`)
        }
        parsed.action = action
    }
    if (sessionIdPrefix !== undefined) parsed.sessionIdPrefix = sessionIdPrefix
    if (taskId !== undefined) parsed.taskId = taskId
    if (rest.length > 0 || (taskId !== undefined && parsed.action !== 'rm')) {
        throw new SessionJobError('bad_args', `unexpected argument: ${rest[0] ?? taskId}`)
    }
    return parsed
}

export async function handleTaskCommand(args: string[]): Promise<void> {
    const parsed = parseTaskArgs(args)
    if (parsed.help || !parsed.action) {
        showHelp()
        return
    }
    if (!parsed.sessionIdPrefix) {
        throw new SessionJobError('bad_args', 'session id is required (use "$HAPI_SESSION_ID" for the current session)')
    }
    // Validate before touching the hub, so a typo never needs a token.
    const body = parsed.action === 'add'
        ? buildCreateTaskRequest({
            text: parsed.text ?? '',
            ...(parsed.at !== undefined ? { at: parsed.at } : {}),
            ...(parsed.every !== undefined ? { every: parsed.every } : {}),
            ...(parsed.times !== undefined ? { times: parsed.times } : {})
        })
        : null
    if (parsed.action === 'rm' && !parsed.taskId) {
        throw new SessionJobError('bad_args', 'task id is required: hapi task rm <session> <task-id>')
    }

    await initializeToken()
    const sessionIdPrefix = parsed.sessionIdPrefix

    if (body) {
        const result = await createSessionTask({ sessionIdPrefix, body })
        console.log(`added ${formatTaskLine(result.task)}`)
        return
    }
    if (parsed.action === 'rm') {
        const result = await deleteSessionTask({ sessionIdPrefix, taskIdPrefix: parsed.taskId! })
        console.log(`removed task ${result.taskId}`)
        return
    }
    const result = await listSessionTasks({ sessionIdPrefix })
    console.log(`session ${result.sessionId}`)
    console.log(result.tasks.length === 0 ? '(no tasks)' : result.tasks.map(formatTaskLine).join('\n'))
}

export const taskCommand: CommandDefinition = {
    name: 'task',
    requiresRuntimeAssets: false,
    run: async ({ commandArgs }) => {
        try {
            await handleTaskCommand(commandArgs)
        } catch (error) {
            if (error instanceof SessionJobError) {
                console.error(chalk.red('hapi task:'), error.message)
                process.exit(exitCodeForSessionJobError(error))
            }
            console.error(chalk.red('hapi task:'), error instanceof Error ? error.message : 'Unknown error')
            if (process.env.DEBUG) {
                console.error(error)
            }
            process.exit(1)
        }
    }
}
