import type { I18nContextValue } from '@/lib/i18n-context'
import type { StopPhase } from '@/hooks/useStopSession'

/** Was der Hinweis zu einem Stopp anbietet (SOF-60, portiert aus tiann/hapi #2723). */
export type StopNoticeActions = {
    /** Beendet den Prozess der Session sofort, ohne zu warten. */
    force: () => void
    /** Fordert den Stopp erneut an. */
    retry: () => void
}

export type StopNoticeView = {
    title: string
    body: string
    action?: { label: string; onClick: () => void }
    /** Wie lange er stehen bleibt; null, bis er geschlossen wird oder erledigt ist. */
    durationMs: number | null
}

/** Wie lange ein Hinweis, der nichts mehr vom Nutzer will, stehen bleibt. */
const LINGER_MS = {
    stopped: 2_000,
    forced: 8_000,
    detached: 8_000
} as const

type Translate = I18nContextValue['t']

/**
 * Der schwebende Hinweis zu einem Stopp, in jeder Phase.
 *
 * Solange der Stopp läuft, sagt er das und bleibt stehen, mit dem Weg zum
 * erzwungenen Stopp griffbereit. Ist die Session gestoppt, sagt er das.
 */
export function stopNoticeFor(phase: StopPhase, actions: StopNoticeActions, t: Translate): StopNoticeView {
    switch (phase) {
        case 'stopping':
            return {
                title: t('stopNotice.stopping'),
                body: t('stopNotice.stoppingBody'),
                action: { label: t('stopNotice.force'), onClick: actions.force },
                durationMs: null,
            }
        case 'forcing':
            return { title: t('stopNotice.forcing'), body: '', durationMs: null }
        case 'stopped':
            return { title: t('stopNotice.stopped'), body: '', durationMs: LINGER_MS.stopped }
        case 'forced':
            return { title: t('stopNotice.forced'), body: t('stopNotice.forcedBody'), durationMs: LINGER_MS.forced }
        case 'detached':
            return { title: t('stopNotice.detached'), body: t('stopNotice.detachedBody'), durationMs: LINGER_MS.detached }
        case 'failed':
            return {
                title: t('stopNotice.failed'),
                body: '',
                action: { label: t('stopNotice.retry'), onClick: actions.retry },
                durationMs: null,
            }
    }
}
