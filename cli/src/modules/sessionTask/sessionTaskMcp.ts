/**
 * MCP surface for session tasks (SOF-165): the agent sets reminders and
 * repeats on its OWN session. The session id is not in the schema, so an
 * auto-approved call cannot write to another session.
 */

import { z } from 'zod'
import { SessionJobError } from '@/modules/sessionJob/sessionJob'
import {
    SESSION_TASK_GATE,
    buildCreateTaskRequest,
    createSessionTask,
    deleteSessionTask,
    formatTaskLine,
    listSessionTasks
} from './sessionTask'

export const SESSION_TASK_TOOL_NAME = 'session_task'

export const SESSION_TASK_TOOL_DESCRIPTION = [
    'Durable reminder / scheduled prompt on THIS HAPI session.',
    SESSION_TASK_GATE,
    'action=add: text + at (one-shot reminder), optionally every (repeat) and times (stop after N runs).',
    'at: duration from now (+3d, 2h, 90m), ISO local time (2026-12-27T09:00) or epoch ms.',
    'every: 1m to 30d (1d, 12h). action=list shows the session\'s tasks with their ids; action=remove takes taskId (or a unique prefix).',
    'The operator sees and edits the same tasks in the session\'s task bar. Tell the operator what you set and when it fires.',
].join(' ')

export const sessionTaskInputSchema: z.ZodTypeAny = z.object({
    action: z.enum(['add', 'list', 'remove']).describe('add=create a reminder/repeat; list=show tasks; remove=delete one'),
    text: z.string().max(20_000).optional().describe('Prompt your future self gets (add). Self-contained: what to check and report.'),
    at: z.string().max(64).optional().describe('First run (add): +3d, 2h, 90m, 2026-12-27T09:00 (local) or epoch ms. Required without every.'),
    every: z.string().max(32).optional().describe('Repeat interval (add), e.g. 1d or 12h. Omit for a one-shot reminder.'),
    times: z.number().int().positive().optional().describe('Stop a repeat after this many runs (add, with every).'),
    taskId: z.string().max(128).optional().describe('Task id or unique prefix (remove).')
})

export type SessionTaskToolArgs = {
    action: 'add' | 'list' | 'remove'
    text?: string
    at?: string
    every?: string
    times?: number
    taskId?: string
}

export async function handleSessionTaskTool(
    args: SessionTaskToolArgs,
    defaultSessionId: string
): Promise<{ text: string; isError: boolean }> {
    const sessionIdPrefix = (defaultSessionId || process.env.HAPI_SESSION_ID || '').trim()
    if (!sessionIdPrefix) {
        return { text: 'own session id required (call from a HAPI-wrapped session)', isError: true }
    }

    try {
        if (args.action === 'list') {
            const result = await listSessionTasks({ sessionIdPrefix })
            if (result.tasks.length === 0) return { text: `session ${result.sessionId}\n(no tasks)`, isError: false }
            return { text: `session ${result.sessionId}\n${result.tasks.map(formatTaskLine).join('\n')}`, isError: false }
        }

        if (args.action === 'remove') {
            if (!args.taskId?.trim()) return { text: 'taskId is required for remove', isError: true }
            const result = await deleteSessionTask({ sessionIdPrefix, taskIdPrefix: args.taskId })
            return { text: `removed task ${result.taskId} on ${result.sessionId}`, isError: false }
        }

        const body = buildCreateTaskRequest({
            text: args.text ?? '',
            ...(args.at !== undefined ? { at: args.at } : {}),
            ...(args.every !== undefined ? { every: args.every } : {}),
            ...(args.times !== undefined ? { times: args.times } : {})
        })
        const result = await createSessionTask({ sessionIdPrefix, body })
        return { text: `added ${formatTaskLine(result.task)} on ${result.sessionId}`, isError: false }
    } catch (error) {
        const message = error instanceof SessionJobError || error instanceof Error ? error.message : String(error)
        return { text: `session_task failed: ${message}`, isError: true }
    }
}
