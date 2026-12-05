import type { Session } from '../sync/syncEngine'
import type { ModelErrorNotification, ModelErrorSendOutcome, NotificationChannel } from '../notifications/notificationTypes'
import type { NotificationSendContext } from '../notifications/notificationSendContext'
import { NATIVE_CONTRACT_VERSION, NativeNotificationComposer, type ComposedNativeNotification } from '../notifications/nativeNotificationComposer'
import { formatModelErrorBody, formatModelErrorTitle } from '../notifications/modelErrorCopy'
import { getAgentName, getSessionName } from '../notifications/sessionInfo'
import type { Store } from '../store'
import type { SSEManager } from '../sse/sseManager'
import type { VisibilityTracker } from '../visibility/visibilityTracker'
import type { FcmSendPayload, AndroidPushSender } from './fcmService'

export class FcmNotificationChannel implements NotificationChannel {
    private readonly composer: NativeNotificationComposer
    /**
     * SOF-80: sessions with at least one delivered notification since their
     * last read. Only these get a `dismiss` message, so reading a session
     * that never notified costs no FCM traffic. In memory only: after a hub
     * restart an older notification is not withdrawn automatically.
     */
    private readonly undismissedSessions: Set<string> = new Set()

    constructor(
        private readonly fcmService: AndroidPushSender,
        private readonly sseManager: SSEManager,
        private readonly visibilityTracker: VisibilityTracker,
        private readonly store?: Store,
        private readonly hubId?: string
    ) {
        this.composer = new NativeNotificationComposer(store)
    }

    async sendPermissionRequest(session: Session, ctx?: NotificationSendContext): Promise<void> {
        if (!session.active) {
            return
        }

        await this.deliver(session, this.toFcmPayload(this.composer.composePermissionRequest(session)), ctx)
    }

    async sendReady(session: Session, ctx?: NotificationSendContext): Promise<void> {
        if (!session.active) {
            return
        }

        await this.deliver(session, this.toFcmPayload(this.composer.composeReady(session)), ctx)
    }

    async sendModelError(
        session: Session,
        notification: ModelErrorNotification,
        ctx?: NotificationSendContext
    ): Promise<ModelErrorSendOutcome> {
        // No active-session guard: NotificationHub only starts dispatch for
        // active sessions, but a bounded backoff retry must still deliver if
        // the session went inactive before the timer fired.

        const agentName = getAgentName(session)
        const sessionName = getSessionName(session)
        const title = formatModelErrorTitle(notification.kind)
        const body = formatModelErrorBody(notification, { agentName, sessionName })
        const tag = `model-error-${session.id}-${notification.eventId}`

        const result = await this.deliver(session, {
            title,
            body,
            tag,
            data: {
                type: 'model-error',
                sessionId: session.id,
                sessionName,
                url: `/sessions/${session.id}`,
                title,
                body,
                contractVersion: NATIVE_CONTRACT_VERSION,
                severity: 'error',
                tag,
                ...(this.hubId ? { hubId: this.hubId } : {})
            }
        }, ctx)
        if ((result?.sent ?? 0) > 0) {
            return 'delivered'
        }
        // No devices registered for this namespace - not a hard failure.
        if ((result?.failed ?? 0) === 0) {
            return 'unavailable'
        }
        return 'failed'
    }

    /**
     * SOF-80: the session was read on some client, so the phone's
     * notifications for it are stale. A silent data message (`type:
     * dismiss`, normal priority) lets the app cancel them. Sent at most once
     * per delivered batch; a send that reached no device is retried on the
     * next read.
     */
    async dismissSession(session: Session): Promise<void> {
        if (!this.undismissedSessions.delete(session.id)) {
            return
        }
        const result = await this.fcmService.sendToNamespace(session.namespace, {
            title: '',
            body: '',
            priority: 'normal',
            data: {
                type: 'dismiss',
                sessionId: session.id,
                sessionName: '',
                url: `/sessions/${session.id}`,
                title: '',
                body: '',
                contractVersion: NATIVE_CONTRACT_VERSION,
                ...(this.hubId ? { hubId: this.hubId } : {})
            }
        })
        if ((result?.sent ?? 0) === 0 && (result?.failed ?? 0) > 0) {
            this.undismissedSessions.add(session.id)
        }
    }

    private toFcmPayload(composed: ComposedNativeNotification): FcmSendPayload {
        return {
            title: composed.title,
            body: composed.body,
            tag: composed.tag,
            data: {
                type: composed.type,
                sessionId: composed.sessionId,
                sessionName: composed.sessionName,
                url: composed.url,
                requestId: composed.requestId,
                title: composed.title,
                body: composed.body,
                contractVersion: NATIVE_CONTRACT_VERSION,
                severity: composed.severity,
                ...(composed.notifySummary ? { notifySummary: composed.notifySummary } : {}),
                ...(this.hubId ? { hubId: this.hubId } : {})
            }
        }
    }

    private async deliver(session: Session, payload: FcmSendPayload, ctx?: NotificationSendContext) {
        // Native companion is the canonical surface: always fire FCM when the
        // hub asks us to. The previous SSE-toast shortcut here meant that
        // when the operator had the PWA open in foreground, the watch got
        // NOTHING - the in-page React toast was the only signal. That broke
        // the wrist-first UX (the whole point of installing a watch app)
        // and confused the operator about whether the agent was making
        // progress. SSE in-page toasts are still emitted by the PWA's own
        // SyncEngine event stream for users who want them; this channel's
        // job is to reach the wrist, period.
        const result = await this.fcmService.sendToNamespace(session.namespace, payload)
        if ((result?.sent ?? 0) > 0) {
            this.undismissedSessions.add(session.id)
            if (ctx?.nativeGate) {
                ctx.nativeGate.sent = true
            }
        }
        return result
    }
}
