import { describe, expect, it } from 'vitest';
import type { AssistantStream } from '@hapi/protocol/types';
import type { SDKAssistantMessage, SDKStreamEventMessage } from '@/claude/sdk';
import { ClaudeAssistantStreamer, assistantMessageSettlesStream } from './assistantStream';

function fakeTimers() {
    let now = 0;
    let nextId = 1;
    const pending = new Map<number, { at: number; fn: () => void }>();
    return {
        timers: {
            now: () => now,
            setTimeout: (fn: () => void, ms: number) => {
                const id = nextId++;
                pending.set(id, { at: now + ms, fn });
                return id;
            },
            clearTimeout: (handle: unknown) => { pending.delete(handle as number); }
        },
        advance(ms: number) {
            now += ms;
            for (const [id, entry] of [...pending].sort((a, b) => a[1].at - b[1].at)) {
                if (entry.at <= now) {
                    pending.delete(id);
                    entry.fn();
                }
            }
        },
        pendingCount: () => pending.size
    };
}

const ev = (event: Record<string, unknown>, parent: string | null = null): SDKStreamEventMessage =>
    ({ type: 'stream_event', event: event as SDKStreamEventMessage['event'], parent_tool_use_id: parent });
const start = (id: string) => ev({ type: 'message_start', message: { id } });
const blockStart = (index: number, type: string) => ev({
    type: 'content_block_start',
    index,
    content_block: type === 'text' ? { type, text: '' } : type === 'thinking' ? { type, thinking: '' } : { type, id: 'toolu_1', name: 'Bash', input: {} }
});
const textDelta = (index: number, text: string) => ev({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
const thinkingDelta = (index: number, thinking: string) => ev({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking } });
const jsonDelta = (index: number, json: string) => ev({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json } });
const blockStop = (index: number) => ev({ type: 'content_block_stop', index });
const assistant = (id: string, blocks: Array<Record<string, unknown>>): SDKAssistantMessage =>
    ({ type: 'assistant', parent_tool_use_id: null as never, message: { id, role: 'assistant', content: blocks } } as unknown as SDKAssistantMessage);

function setup() {
    const clock = fakeTimers();
    const sent: Array<AssistantStream | null> = [];
    const streamer = new ClaudeAssistantStreamer((stream) => sent.push(stream), { intervalMs: 500, timers: clock.timers });
    return { clock, sent, streamer };
}

describe('ClaudeAssistantStreamer', () => {
    it('sends the first snapshot at once, then throttles cumulative snapshots', () => {
        const { clock, sent, streamer } = setup();
        streamer.handleStreamEvent(start('msg_1'));
        streamer.handleStreamEvent(blockStart(0, 'text'));
        streamer.handleStreamEvent(textDelta(0, 'Hal'));
        expect(sent).toEqual([{ id: 'msg_1:0', messageId: 'msg_1', kind: 'text', text: 'Hal' }]);

        streamer.handleStreamEvent(textDelta(0, 'lo'));
        clock.advance(200);
        streamer.handleStreamEvent(textDelta(0, ' Welt'));
        expect(sent).toHaveLength(1);
        clock.advance(300);
        expect(sent).toHaveLength(2);
        expect(sent[1]).toMatchObject({ id: 'msg_1:0', text: 'Hallo Welt' });
    });

    it('clears the snapshot only after the final message was sent, with no duplicate', () => {
        const { clock, sent, streamer } = setup();
        streamer.handleStreamEvent(start('msg_1'));
        streamer.handleStreamEvent(blockStart(0, 'text'));
        streamer.handleStreamEvent(textDelta(0, 'Hallo'));
        streamer.handleStreamEvent(textDelta(0, ' Welt'));
        const final = assistant('msg_1', [{ type: 'text', text: 'Hallo Welt' }]);
        streamer.handleAssistantMessage(final);
        // The pending throttled snapshot is dropped: the final message follows.
        clock.advance(1_000);
        expect(sent).toHaveLength(1);
        streamer.handleStreamEvent(blockStop(0));

        streamer.onMessageSent({ type: 'assistant', message: final.message });
        expect(sent.at(-1)).toBeNull();
        expect(sent).toHaveLength(2);
        // A second send of the same line does nothing.
        streamer.onMessageSent({ type: 'assistant', message: final.message });
        expect(sent).toHaveLength(2);
    });

    it('streams thinking as reasoning and never streams tool input JSON', () => {
        const { sent, streamer } = setup();
        streamer.handleStreamEvent(start('msg_1'));
        streamer.handleStreamEvent(blockStart(0, 'thinking'));
        streamer.handleStreamEvent(thinkingDelta(0, 'Ich überlege'));
        expect(sent.at(-1)).toMatchObject({ id: 'msg_1:0', kind: 'reasoning', text: 'Ich überlege' });
        const thinkingFinal = assistant('msg_1', [{ type: 'thinking', thinking: 'Ich überlege kurz', signature: 'x' }]);
        streamer.handleAssistantMessage(thinkingFinal);
        streamer.onMessageSent({ type: 'assistant', message: thinkingFinal.message });
        expect(sent.at(-1)).toBeNull();

        streamer.handleStreamEvent(blockStart(1, 'tool_use'));
        streamer.handleStreamEvent(jsonDelta(1, '{"command":"ls"}'));
        expect(sent).toHaveLength(2);
    });

    it('keeps separate stream ids for several text blocks of one message', () => {
        const { sent, streamer } = setup();
        streamer.handleStreamEvent(start('msg_1'));
        streamer.handleStreamEvent(blockStart(0, 'text'));
        streamer.handleStreamEvent(textDelta(0, 'Erst'));
        const first = assistant('msg_1', [{ type: 'text', text: 'Erst' }]);
        streamer.handleAssistantMessage(first);
        streamer.handleStreamEvent(blockStop(0));
        streamer.handleStreamEvent(blockStart(1, 'text'));
        streamer.handleStreamEvent(textDelta(1, 'Dann'));
        expect(sent.at(-1)).toMatchObject({ id: 'msg_1:1', text: 'Dann' });
        // The first block's final, sent late, must not clear the second block.
        streamer.onMessageSent({ type: 'assistant', message: first.message });
        expect(sent.at(-1)).toMatchObject({ id: 'msg_1:1' });
    });

    it('ignores subagent (sidechain) deltas', () => {
        const { sent, streamer } = setup();
        streamer.handleStreamEvent(ev({ type: 'message_start', message: { id: 'msg_sub' } }, 'toolu_task'));
        streamer.handleStreamEvent(ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, 'toolu_task'));
        streamer.handleStreamEvent(ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'sub' } }, 'toolu_task'));
        expect(sent).toHaveLength(0);
    });

    it('reset clears a stream that never got a final message (abort)', () => {
        const { clock, sent, streamer } = setup();
        streamer.handleStreamEvent(start('msg_1'));
        streamer.handleStreamEvent(blockStart(0, 'text'));
        streamer.handleStreamEvent(textDelta(0, 'Halb'));
        streamer.handleStreamEvent(textDelta(0, 'fertig'));
        streamer.reset();
        expect(sent.at(-1)).toBeNull();
        expect(clock.pendingCount()).toBe(0);
        streamer.reset();
        expect(sent.filter((s) => s === null)).toHaveLength(1);
    });
});

describe('assistantMessageSettlesStream', () => {
    const stream: AssistantStream = { id: 'msg_1:0', messageId: 'msg_1', kind: 'text', text: 'Hallo' };
    it('matches only the same message id, kind and text prefix', () => {
        expect(assistantMessageSettlesStream({ id: 'msg_1', content: [{ type: 'text', text: 'Hallo Welt' }] }, stream)).toBe(true);
        expect(assistantMessageSettlesStream({ id: 'msg_2', content: [{ type: 'text', text: 'Hallo Welt' }] }, stream)).toBe(false);
        expect(assistantMessageSettlesStream({ id: 'msg_1', content: [{ type: 'thinking', thinking: 'Hallo' }] }, stream)).toBe(false);
        expect(assistantMessageSettlesStream({ id: 'msg_1', content: [{ type: 'text', text: 'Tschüss' }] }, stream)).toBe(false);
    });
});
