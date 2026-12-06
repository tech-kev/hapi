import type { AssistantStream } from '@hapi/protocol/types'
import { settlesAssistantStream } from '@hapi/protocol/messages'

/**
 * A snapshot older than this is treated as gone. The CLI re-sends an open
 * block at least every few hundred milliseconds while text arrives, and it
 * clears the snapshot at the end of a block or turn, so an entry this old
 * only survives a CLI that vanished mid-stream.
 */
export const ASSISTANT_STREAM_STALE_MS = 2 * 60_000

type Entry = { stream: AssistantStream; updatedAt: number }

/**
 * SOF-58: the newest live assistant snapshot per session, in memory only.
 * Streams are never written to the message store; a late subscriber gets
 * the current snapshot (or nothing) and then the final message.
 */
export class AssistantStreamRegistry {
    private readonly streams = new Map<string, Entry>()

    constructor(private readonly now: () => number = Date.now) {}

    /** Store or clear. Returns whether anything visible changed. */
    set(sessionId: string, stream: AssistantStream | null): boolean {
        if (stream === null) {
            return this.streams.delete(sessionId)
        }
        const previous = this.streams.get(sessionId)
        this.streams.set(sessionId, { stream, updatedAt: this.now() })
        return !previous
            || previous.stream.id !== stream.id
            || previous.stream.text !== stream.text
            || previous.stream.kind !== stream.kind
    }

    get(sessionId: string): AssistantStream | null {
        const entry = this.streams.get(sessionId)
        if (!entry) return null
        if (this.now() - entry.updatedAt > ASSISTANT_STREAM_STALE_MS) {
            this.streams.delete(sessionId)
            return null
        }
        return entry.stream
    }

    has(sessionId: string): boolean {
        return this.streams.has(sessionId)
    }

    /** Clear when `content` is the final message of the current snapshot. */
    settleWith(sessionId: string, content: unknown): boolean {
        const entry = this.streams.get(sessionId)
        if (!entry || !settlesAssistantStream(content, entry.stream)) return false
        this.streams.delete(sessionId)
        return true
    }
}
