import type { BackgroundTerminal, BackgroundWorkRef } from '@hapi/protocol/backgroundWork';
import { findClaudeBackgroundLaunchId, findClaudeMovedToBackgroundId } from '@hapi/protocol/backgroundWork';
import type { RawJSONLines } from '../types';

const TASK_ID_PATTERN = /<task-id>([\s\S]*?)<\/task-id>/;
const TOOL_USE_ID_PATTERN = /<tool-use-id>([\s\S]*?)<\/tool-use-id>/;
const STATUS_PATTERN = /<status>([\s\S]*?)<\/status>/;
const SUMMARY_PATTERN = /<summary>([\s\S]*?)<\/summary>/;
const QUOTED_COMMAND_PREFIX = /^Background command "[\s\S]*"\s+(?=(?:completed|failed|exited|was stopped|didn't finish)\b)/i;
const EXIT_CODE_PATTERNS = [
    /\(exit code (-?\d+)\b/,
    /\bfailed with exit code (-?\d+)\b/,
    /\bexited with code (-?\d+)\b/
];
const NON_COMMAND_SUMMARY_PATTERN = /^(?:Monitor|Agent)\b/i;
const FAILED_STATUS_TAGS = new Set(['failed', 'killed', 'stopped']);

function summaryTail(summary: string): string {
    return summary.replace(QUOTED_COMMAND_PREFIX, '');
}

function parseSummaryExitCode(tail: string): number | null {
    for (const pattern of EXIT_CODE_PATTERNS) {
        const raw = pattern.exec(tail)?.[1];
        if (raw !== undefined) return Number(raw);
    }
    return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

export type BackgroundCompletion = {
    callId: string;
    ref: BackgroundWorkRef;
    failed: boolean;
    summary: string;
};

/**
 * Keeps the native background id reported by Bash results next to the call id
 * that started it. Both the completion notice and the task snapshot only carry
 * the native id, so this map is what links them back to the starting card.
 *
 * The tracker lives for one launcher process. A native id is bound on first
 * launch and released on completion; a later result with the same id must not
 * take over a live binding.
 */
export class ClaudeBackgroundWorkTracker {
    private readonly callIdByNativeId = new Map<string, string>();
    private readonly backgroundCallIds = new Set<string>();
    private readonly bashCallIds = new Set<string>();
    private readonly completedCallIds = new Set<string>();
    /**
     * Agent task id -> the Agent call that started it; its steps are stored
     * under that call id. The first link wins and survives reset(): an agent
     * resumed via SendMessage keeps writing under its original call.
     */
    private readonly agentCallIdByTaskId = new Map<string, string>();
    private lastSnapshot: RawJSONLines | null = null;

    reset(): void {
        this.callIdByNativeId.clear();
        this.backgroundCallIds.clear();
        this.bashCallIds.clear();
        this.completedCallIds.clear();
    }

    observeToolUses(message: unknown): void {
        const record = asRecord(message);
        if (!record || record.type !== 'assistant') return;
        const inner = asRecord(record.message);
        if (!Array.isArray(inner?.content)) return;
        for (const block of inner.content) {
            const toolUse = asRecord(block);
            if (toolUse?.type !== 'tool_use') continue;
            if (typeof toolUse.id !== 'string' || toolUse.name !== 'Bash') continue;
            // A subagent's command has no card in the main timeline to update.
            if (record.parent_tool_use_id) continue;
            if (asRecord(toolUse.input)?.run_in_background === true) {
                this.backgroundCallIds.add(toolUse.id);
            } else {
                this.bashCallIds.add(toolUse.id);
            }
        }
    }

    annotateLaunch(logMessage: RawJSONLines): { logMessage: RawJSONLines; refs: BackgroundWorkRef[] } {
        if (logMessage.type !== 'user') return { logMessage, refs: [] };
        const blocks = (logMessage.message as { content?: unknown }).content;
        if (!Array.isArray(blocks)) return { logMessage, refs: [] };

        const refs: BackgroundWorkRef[] = [];
        const annotated = blocks.map((block) => {
            const record = asRecord(block);
            if (!record || record.type !== 'tool_result' || typeof record.tool_use_id !== 'string') return block;
            const callId = record.tool_use_id;
            const explicit = this.backgroundCallIds.has(callId);
            const foregroundBash = !explicit && this.bashCallIds.delete(callId);
            if (!explicit && !foregroundBash) return block;
            const nativeId = explicit
                ? findClaudeBackgroundLaunchId(record.content)
                : findClaudeMovedToBackgroundId(record.content);
            if (!nativeId) return block;
            if (this.callIdByNativeId.has(nativeId)) return block;
            if (foregroundBash) this.backgroundCallIds.add(callId);
            this.callIdByNativeId.set(nativeId, callId);
            const ref: BackgroundWorkRef = {
                moment: 'start',
                terminal: { status: 'running' },
                nativeId
            };
            refs.push(ref);
            return { ...record, background: ref };
        });

        if (refs.length === 0) return { logMessage, refs };
        return {
            logMessage: { ...logMessage, message: { ...logMessage.message, content: annotated } } as RawJSONLines,
            refs
        };
    }

    /** The notice as a user message: XML tags in the text (older Claude Code versions). */
    completeFromNotification(content: unknown): BackgroundCompletion | null {
        if (typeof content !== 'string' || !content.trimStart().startsWith('<task-notification>')) return null;
        return this.complete({
            toolUseId: TOOL_USE_ID_PATTERN.exec(content)?.[1]?.trim(),
            nativeId: TASK_ID_PATTERN.exec(content)?.[1]?.trim(),
            status: STATUS_PATTERN.exec(content)?.[1]?.trim() ?? '',
            summary: SUMMARY_PATTERN.exec(content)?.[1]?.trim() ?? ''
        });
    }

    /**
     * The notice as a `system` message with subtype `task_notification`. Claude
     * Code 2.1.357 sends only this form on the SDK stream (SOF-173).
     */
    completeFromSystemMessage(message: unknown): BackgroundCompletion | null {
        const record = asRecord(message);
        if (record?.type !== 'system' || record.subtype !== 'task_notification') return null;
        const text = (value: unknown): string | undefined => typeof value === 'string' ? value.trim() : undefined;
        return this.complete({
            toolUseId: text(record.tool_use_id),
            nativeId: text(record.task_id),
            status: text(record.status) ?? '',
            summary: text(record.summary) ?? ''
        });
    }

    /** Whether this user-message notice repeats an end that already reached its card. */
    isRepeatedNotification(content: unknown): boolean {
        if (typeof content !== 'string' || !content.trimStart().startsWith('<task-notification>')) return false;
        const toolUseId = TOOL_USE_ID_PATTERN.exec(content)?.[1]?.trim();
        return toolUseId !== undefined && this.completedCallIds.has(toolUseId);
    }

    private complete(notice: {
        toolUseId?: string;
        nativeId?: string;
        status: string;
        summary: string;
    }): BackgroundCompletion | null {
        const { toolUseId, nativeId, summary } = notice;
        if (NON_COMMAND_SUMMARY_PATTERN.test(summary)) return null;

        let callId: string | undefined;
        if (toolUseId) {
            if (this.backgroundCallIds.has(toolUseId)) {
                callId = toolUseId;
            }
        } else if (nativeId) {
            callId = this.callIdByNativeId.get(nativeId);
        }
        if (!callId) return null;

        this.completedCallIds.add(callId);
        this.backgroundCallIds.delete(callId);
        if (nativeId && this.callIdByNativeId.get(nativeId) === callId) {
            this.callIdByNativeId.delete(nativeId);
        } else {
            for (const [mappedNativeId, mappedCallId] of this.callIdByNativeId) {
                if (mappedCallId === callId) this.callIdByNativeId.delete(mappedNativeId);
            }
        }

        const tail = summaryTail(summary);
        const exitCode = parseSummaryExitCode(tail);
        const terminal: BackgroundTerminal = exitCode === null
            ? { status: 'unknown' }
            : { status: 'exited', exitCode };
        const statusTag = notice.status.toLowerCase();
        const failed = (exitCode !== null && exitCode !== 0)
            || FAILED_STATUS_TAGS.has(statusTag)
            || /\bwas stopped\b|didn't finish before the previous session ended/i.test(tail);
        return {
            callId,
            ref: { moment: 'complete', ...(nativeId ? { nativeId } : {}), terminal },
            failed,
            summary
        };
    }

    /**
     * Claude names an agent's call only in `task_started`, which follows the
     * snapshot listing the agent. Returns that snapshot again, now linked, or
     * null when there is nothing new to report.
     */
    linkStartedAgent(message: unknown): RawJSONLines | null {
        const record = asRecord(message);
        if (record?.type !== 'system' || record.subtype !== 'task_started' || record.task_type !== 'local_agent') return null;
        const { task_id: taskId, tool_use_id: callId } = record;
        if (typeof taskId !== 'string' || typeof callId !== 'string') return null;
        if (this.agentCallIdByTaskId.has(taskId)) return null;
        this.agentCallIdByTaskId.set(taskId, callId);

        const tasks = (this.lastSnapshot as { tasks?: unknown } | null)?.tasks;
        const listed = Array.isArray(tasks) && tasks.some((task) => asRecord(task)?.task_id === taskId);
        return listed ? this.withSnapshotCallIds(this.lastSnapshot!) : null;
    }

    withSnapshotCallIds(logMessage: RawJSONLines): RawJSONLines {
        if (logMessage.type !== 'system' || logMessage.subtype !== 'background_tasks_changed') return logMessage;
        const tasks = (logMessage as RawJSONLines & { tasks?: unknown }).tasks;
        if (!Array.isArray(tasks)) return logMessage;

        const linked = tasks.map((task) => {
            const record = asRecord(task);
            if (!record || typeof record.task_id !== 'string') return task;
            const callId = this.callIdByNativeId.get(record.task_id) ?? this.agentCallIdByTaskId.get(record.task_id);
            return callId ? { ...record, callId } : task;
        });
        this.lastSnapshot = { ...logMessage, tasks: linked } as RawJSONLines;
        return this.lastSnapshot;
    }
}
