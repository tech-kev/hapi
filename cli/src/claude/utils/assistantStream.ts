import { ASSISTANT_STREAM_MAX_TEXT_CHARS, type AssistantStream } from '@hapi/protocol/schemas';
import type { SDKAssistantMessage, SDKStreamEventMessage } from '@/claude/sdk';

/** Throttle for live snapshots (SOF-58: one update every 400-600 ms). */
export const ASSISTANT_STREAM_INTERVAL_MS = 500;

type OpenBlock = {
    id: string;
    messageId: string;
    index: number;
    kind: AssistantStream['kind'];
    text: string;
    /** No more snapshots: the final message arrived or the block got too long. */
    closed: boolean;
    publishedOnce: boolean;
};

type Timers = {
    now: () => number;
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
};

const defaultTimers: Timers = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function blockKind(type: unknown): AssistantStream['kind'] | null {
    if (type === 'text') return 'text';
    if (type === 'thinking') return 'reasoning';
    return null;
}

/**
 * True when `message` (a Claude assistant message, SDK or transcript shape)
 * is the final version of `stream`: same API message id and a block of the
 * same kind whose text starts with the streamed text.
 */
export function assistantMessageSettlesStream(message: unknown, stream: AssistantStream): boolean {
    if (!isRecord(message) || message.id !== stream.messageId || !Array.isArray(message.content)) return false;
    const field = stream.kind === 'text' ? 'text' : 'thinking';
    return message.content.some((block) => isRecord(block)
        && block.type === field
        && typeof block[field] === 'string'
        && (block[field] as string).startsWith(stream.text));
}

/**
 * Turns Claude's `--include-partial-messages` deltas into throttled live
 * snapshots of the text/thinking block being written (SOF-58).
 *
 * - Only main-thread text and thinking blocks stream; tool input JSON and
 *   subagent (sidechain) output do not.
 * - The first snapshot of a block goes out at once, later ones at most every
 *   `intervalMs`. Snapshots are cumulative and keyed `<messageId>:<index>`.
 * - When Claude delivers the complete assistant message the block stops
 *   streaming; the snapshot is cleared right after that message was sent
 *   (`onMessageSent`), so viewers never see a gap or a duplicate.
 * - `reset()` (turn end, abort, process exit) clears whatever is still shown.
 */
export class ClaudeAssistantStreamer {
    private messageId: string | null = null;
    private block: OpenBlock | null = null;
    private published: AssistantStream | null = null;
    private lastPublishAt = Number.NEGATIVE_INFINITY;
    private timer: unknown = null;
    private readonly intervalMs: number;
    private readonly timers: Timers;

    constructor(
        private readonly sink: (stream: AssistantStream | null) => void,
        options: { intervalMs?: number; timers?: Timers } = {}
    ) {
        this.intervalMs = options.intervalMs ?? ASSISTANT_STREAM_INTERVAL_MS;
        this.timers = options.timers ?? defaultTimers;
    }

    handleStreamEvent(message: SDKStreamEventMessage): void {
        // Subagent output streams inside its Task card, not as the reply.
        if (message.parent_tool_use_id) return;
        const event = message.event;
        if (!isRecord(event)) return;

        switch (event.type) {
            case 'message_start': {
                const apiMessage = isRecord(event.message) ? event.message : null;
                this.messageId = typeof apiMessage?.id === 'string' && apiMessage.id ? apiMessage.id : null;
                this.closeBlock();
                this.block = null;
                return;
            }
            case 'content_block_start': {
                this.closeBlock();
                this.block = null;
                const contentBlock = isRecord(event.content_block) ? event.content_block : null;
                const kind = blockKind(contentBlock?.type);
                if (!kind || !this.messageId || typeof event.index !== 'number') return;
                const initial = kind === 'text' ? contentBlock?.text : contentBlock?.thinking;
                this.block = {
                    id: `${this.messageId}:${event.index}`,
                    messageId: this.messageId,
                    index: event.index,
                    kind,
                    text: typeof initial === 'string' ? initial : '',
                    closed: false,
                    publishedOnce: false
                };
                if (this.block.text) this.schedule();
                return;
            }
            case 'content_block_delta': {
                const block = this.block;
                if (!block || block.closed || event.index !== block.index) return;
                const delta = isRecord(event.delta) ? event.delta : null;
                if (!delta) return;
                let piece: unknown;
                if (block.kind === 'text' && delta.type === 'text_delta') piece = delta.text;
                else if (block.kind === 'reasoning' && delta.type === 'thinking_delta') piece = delta.thinking;
                if (typeof piece !== 'string' || piece.length === 0) return;
                block.text += piece;
                if (block.text.length > ASSISTANT_STREAM_MAX_TEXT_CHARS) {
                    // Too long to stream: keep the last snapshot until the
                    // final message replaces it.
                    this.closeBlock();
                    return;
                }
                this.schedule();
                return;
            }
            case 'content_block_stop': {
                if (this.block && event.index === this.block.index) this.closeBlock();
                return;
            }
            default:
                return;
        }
    }

    /** The complete assistant message arrived (before it is sent). */
    handleAssistantMessage(message: SDKAssistantMessage): void {
        if (message.parent_tool_use_id) return;
        const block = this.block;
        const apiMessage: unknown = message.message;
        if (!block || !isRecord(apiMessage) || apiMessage.id !== block.messageId) return;
        const content = Array.isArray(apiMessage.content) ? apiMessage.content : [];
        if (content.some((part) => isRecord(part) && blockKind(part.type) === block.kind)) this.closeBlock();
    }

    /** Called after a transcript line went to the hub, in send order. */
    onMessageSent(logMessage: unknown): void {
        const published = this.published;
        if (!published || !isRecord(logMessage) || logMessage.type !== 'assistant' || logMessage.isSidechain === true) return;
        if (!assistantMessageSettlesStream(logMessage.message, published)) return;
        this.published = null;
        this.sink(null);
    }

    /** Turn over, aborted or process gone: drop the open block and clear. */
    reset(): void {
        this.cancelTimer();
        this.block = null;
        this.messageId = null;
        if (this.published) {
            this.published = null;
            this.sink(null);
        }
    }

    dispose(): void {
        this.cancelTimer();
        this.block = null;
        this.messageId = null;
        this.published = null;
    }

    private closeBlock(): void {
        if (this.block) this.block.closed = true;
        this.cancelTimer();
    }

    private cancelTimer(): void {
        if (this.timer !== null) {
            this.timers.clearTimeout(this.timer);
            this.timer = null;
        }
    }

    private schedule(): void {
        const block = this.block;
        if (!block || block.closed || this.timer !== null) return;
        const wait = block.publishedOnce
            ? this.lastPublishAt + this.intervalMs - this.timers.now()
            : 0;
        if (wait <= 0) {
            this.publish();
            return;
        }
        this.timer = this.timers.setTimeout(() => {
            this.timer = null;
            this.publish();
        }, wait);
    }

    private publish(): void {
        const block = this.block;
        if (!block || block.closed || !block.text) return;
        const published = this.published;
        if (published && published.id === block.id && published.text === block.text) return;
        const stream: AssistantStream = {
            id: block.id,
            messageId: block.messageId,
            kind: block.kind,
            text: block.text
        };
        block.publishedOnce = true;
        this.lastPublishAt = this.timers.now();
        this.published = stream;
        this.sink(stream);
    }
}
