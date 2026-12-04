import { describe, expect, it } from 'bun:test'
import type { Session } from '../sync/syncEngine'
import { PushNotificationChannel } from '../push/pushNotificationChannel'
import type { PushPayload } from '../push/pushService'
import { composeInputRequestNotification } from './inputRequest'

const session: Session = {
    id: 'session-input', namespace: 'default', active: true,
    seq: 1, createdAt: 0, updatedAt: 0, activeAt: 0,
    metadataVersion: 0, agentStateVersion: 0, thinking: false, thinkingAt: 0,
    model: null, modelReasoningEffort: null, effort: null, serviceTier: null,
    metadata: { flavor: 'codex', name: '查看 PR #1842 的改动', path: '/project', host: 'test' },
    agentState: { requests: {
        'request-input': { tool: 'request_user_input', toolCallId: 'not-the-request-id', arguments: {
            threadId: 'private-thread', questions: [{ id: 'scope', question: '需要检查安全性吗？' },
                { id: 'tests', question: '需要补测试吗？' }]
        } },
        'request-approval': { tool: 'Bash', arguments: { command: 'echo second' } }
    } }
}
const expected = composeInputRequestNotification(session)!

describe('input-request notification channels', () => {
    it.each([
        { visible: false, toastCount: 0, nativeSent: false, delivery: 'push' },
        { visible: true, toastCount: 1, nativeSent: false, delivery: 'toast' },
        { visible: true, toastCount: 0, nativeSent: false, delivery: 'push' },
        { visible: true, toastCount: 1, nativeSent: true, delivery: 'native' }
    ])('keeps Web fallback and toast routing for $delivery (visible=$visible, count=$toastCount)', async ({ visible, toastCount, nativeSent, delivery }) => {
        const pushed: PushPayload[] = []
        const toasts: Array<{ data: { title: string; body: string; sessionId: string; url: string } }> = []
        const channel = new PushNotificationChannel({ sendToNamespace: async (namespace: string, payload: PushPayload) => {
            expect(namespace).toBe(session.namespace)
            pushed.push(payload)
        } } as never, { sendToast: async (_namespace: string, event: typeof toasts[number]) => {
            toasts.push(event)
            return toastCount
        } } as never, { hasVisibleConnection: () => visible } as never, '')
        await channel.sendPermissionRequest(session, { nativeGate: { sent: nativeSent } })
        expect(pushed).toHaveLength(delivery === 'push' ? 1 : 0)
        expect(toasts).toHaveLength(visible && !nativeSent ? 1 : 0)
        if (pushed[0]) expect(pushed[0]).toEqual({ title: expected.title, body: expected.body, tag: expected.tag,
            data: { type: 'input-request', sessionId: session.id, requestId: 'request-input', url: expected.url } })
        if (toasts[0]) expect(toasts[0].data).toEqual({ title: expected.title, body: expected.body,
            sessionId: session.id, url: expected.url })
    })
})
