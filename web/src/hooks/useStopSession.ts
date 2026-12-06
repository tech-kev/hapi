import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, type ApiClient } from '@/api/client'
import type { ForceStopOutcome } from '@hapi/protocol/schemas'
import { stopNoticeFor } from '@/components/StopNotice'
import { requestFailureMessage } from '@/lib/requestFailure'
import { useOptionalToast } from '@/lib/toast-context'
import { useTranslation } from '@/lib/use-translation'

/**
 * SOF-60 (portiert aus tiann/hapi #2723): so lange bekommt der Agent nach
 * „Stopp“, bevor die Session zum Stoppen gezwungen wird. Ein Turn, der auf
 * einen Abbruch reagiert, ist bis dahin längst gestoppt.
 */
export const STOP_FORCE_AFTER_MS = 5_000

/**
 * - `stopping`: der Abbruch ist raus, der Agent läuft noch.
 * - `forcing`: der Hub beendet den Prozess der Session.
 * - `stopped`: der Agent hat gestoppt.
 * - `forced`: der Hub hat den Prozess beendet; die Session ist offline bis zur nächsten Nachricht.
 * - `detached`: der Hub konnte die Session nur bei sich als gestoppt markieren.
 * - `failed`: der Hub konnte die Session nicht stoppen.
 */
export type StopPhase = 'stopping' | 'forcing' | 'stopped' | 'forced' | 'detached' | 'failed'

const PHASE_OF_OUTCOME: Record<ForceStopOutcome, StopPhase> = {
    'already-idle': 'stopped',
    aborted: 'stopped',
    killed: 'forced',
    detached: 'detached',
}

/** Ob gerade ein Stopp läuft: der Button dreht sich und tut nichts. */
export function stopIsUnderWay(phase: StopPhase | null): boolean {
    return phase === 'stopping' || phase === 'forcing'
}

/** Ob der letzte Stopp vorbei ist und die Session so gelassen hat. */
export function stopIsOver(phase: StopPhase | null): boolean {
    return phase === 'stopped' || phase === 'forced' || phase === 'detached'
}

export type UseStopSessionInput = {
    api: ApiClient | null
    sessionId: string
    /** Der Turn, für den der Stopp-Button da ist, läuft noch. Ist das vorbei, gilt die Session als gestoppt. */
    running: boolean
    /** Die Session lässt sich nach dem Beenden ihres Prozesses fortsetzen, der Prozess darf also beendet werden. */
    canKill: boolean
    /** Der Hub hat den Abbruch angenommen. */
    onAborted?: () => void
}

export type StopSessionState = {
    phase: StopPhase | null
    /** Ein Stopp läuft. */
    busy: boolean
    /** Startet einen Stopp. Der Hinweis steht sofort, bevor der Hub gefragt wird. */
    stop: () => void
    /** Beendet den Prozess der Session sofort, ohne zu warten. */
    force: () => void
}

type Progress = {
    phase: StopPhase | null
    /** Was beim Scheitern schiefging, in Worten für den Nutzer. */
    detail: string
}

const NO_PROGRESS: Progress = { phase: null, detail: '' }

/**
 * Stoppt die Session und sagt in einem schwebenden Hinweis, was daraus wird.
 *
 * Der Hinweis steht, sobald Stopp gedrückt ist. Was er sagt, richtet sich nach
 * dem Hub: gestoppt ist die Session, wenn der Hub ihren Turn als beendet meldet,
 * egal was aus der Abbruch-Anfrage wurde. Konnte der Abbruch den Agent nicht
 * erreichen (CLI-Socket weg oder keine Antwort), beendet der Hub den Prozess
 * sofort. Ebenso, wenn der Agent fünf Sekunden später noch läuft oder der
 * Nutzer „Stopp erzwingen“ drückt.
 */
export function useStopSession(input: UseStopSessionInput): StopSessionState {
    const { sessionId, running } = input
    const toast = useOptionalToast()
    const { t } = useTranslation()
    // Ein Stopp gehört zu der Session, für die er angefordert wurde: dieselbe Ansicht kann eine andere zeigen.
    const [askedFor, setAskedFor] = useState('')
    const [progress, setProgress] = useState<Progress>(NO_PROGRESS)
    const phase = askedFor === sessionId ? progress.phase : null
    const detail = askedFor === sessionId ? progress.detail : ''

    const attemptRef = useRef(0)
    const phaseRef = useRef<StopPhase | null>(null)
    const forcingRef = useRef(false)
    const dismissedRef = useRef(false)
    const wasRunningRef = useRef(running)
    /** Der Button im Hinweis wurde gedrückt: dass er verschwindet, ist kein Wegklicken. */
    const pressedOnNoticeRef = useRef(false)
    // Zur Aufrufzeit gelesen, damit die Handler von Render zu Render dieselben bleiben.
    const latest = useRef(input)
    latest.current = input
    const toastRef = useRef(toast)
    toastRef.current = toast
    const tRef = useRef(t)
    tRef.current = t

    const noticeKey = `stop:${sessionId}`

    const publish = useCallback((next: StopPhase | null, failure = '') => {
        phaseRef.current = next
        setAskedFor(sessionId)
        setProgress({ phase: next, detail: failure })
    }, [sessionId])

    /** Lässt den Hub den Prozess der Session beenden. Seine Antwort beendet den Stopp, so oder so. */
    const beginForce = useCallback((attempt: number) => {
        if (attempt !== attemptRef.current || forcingRef.current) return
        const hub = latest.current.api
        if (!hub) {
            publish('failed')
            return
        }
        forcingRef.current = true
        publish('forcing')
        const settle = (next: StopPhase, failure = '') => {
            if (attempt !== attemptRef.current) return
            forcingRef.current = false
            publish(next, failure)
        }
        // Wartet höchstens so lange wie jede schreibende Anfrage (ApiClient: 30 s).
        hub.forceStopSession(sessionId, { kill: latest.current.canKill }).then(
            (result) => {
                const outcome = result?.outcome
                settle(outcome !== undefined && outcome in PHASE_OF_OUTCOME ? PHASE_OF_OUTCOME[outcome] : 'failed')
            },
            (error: unknown) => settle('failed', requestFailureMessage(error, '', tRef.current)),
        )
    }, [publish, sessionId])

    const stop = useCallback(() => {
        if (stopIsUnderWay(phaseRef.current)) return
        const attempt = ++attemptRef.current
        forcingRef.current = false
        dismissedRef.current = false
        publish('stopping')
        const hub = latest.current.api
        if (!hub) {
            beginForce(attempt)
            return
        }
        hub.abortSession(sessionId).then(
            () => {
                if (attempt !== attemptRef.current) return
                latest.current.onAborted?.()
            },
            (error: unknown) => {
                if (attempt !== attemptRef.current || phaseRef.current !== 'stopping') return
                if (error instanceof ApiError && error.code === 'session_inactive') {
                    publish('stopped')
                    return
                }
                // Niemand hat den Abbruch angenommen (kein CLI-Socket, oder einer, der nicht antwortet):
                // auf das Beenden des Prozesses muss man dann nicht fünf Sekunden warten.
                beginForce(attempt)
            }
        )
    }, [beginForce, publish, sessionId])

    /** Beendet den Prozess jetzt: aus dem Hinweis, solange der Agent läuft, oder erneut, nachdem es scheiterte. */
    const force = useCallback(() => {
        if (phaseRef.current === null || phaseRef.current === 'forcing') return
        // Ein Toast nimmt sich selbst weg, wenn sein Button gedrückt wird. Das ist kein Wegklicken:
        // der Nutzer will den Stopp und soll sehen, wie er ausgeht.
        pressedOnNoticeRef.current = true
        beginForce(attemptRef.current)
    }, [beginForce])

    // Nach fünf Sekunden wird ein noch laufender Agent zum Stoppen gezwungen.
    useEffect(() => {
        if (phase !== 'stopping') return
        const attempt = attemptRef.current
        const timer = setTimeout(() => beginForce(attempt), STOP_FORCE_AFTER_MS)
        return () => clearTimeout(timer)
    }, [phase, beginForce])

    // Was der Hub über die Session sagt, bestimmt den Hinweis.
    useEffect(() => {
        const wasRunning = wasRunningRef.current
        wasRunningRef.current = running
        if (phase === 'stopping') {
            if (!running) publish('stopped')
            return
        }
        if (phase === 'failed' && !running) {
            // Sie hat doch noch gestoppt.
            publish('stopped')
            return
        }
        if (!stopIsOver(phase) || wasRunning || !running) return
        // Der gestoppte Turn, der mit der Antwort seiner Maschine zurückkommt, ist kein neuer:
        // der Hinweis bleibt seine Zeit stehen.
        if (phase === 'detached') return
        // Ein Hinweis zu einer gestoppten Session ist Geschichte, sobald der Agent wieder arbeitet.
        publish(null)
    }, [phase, running, publish])

    // Der Hinweis: ein Toast unter einem Namen, der im Lauf des Stopps an Ort und Stelle ersetzt wird.
    const noticeKeyRef = useRef(noticeKey)
    noticeKeyRef.current = noticeKey
    const addToastRef = useRef(toast?.addToast)
    addToastRef.current = toast?.addToast
    const noticeUpForRef = useRef<string | null>(null)
    useEffect(() => {
        if (!addToastRef.current) return
        // Ein gescheiterter Stopp wird auch nach Wegklicken gemeldet: der Nutzer soll es wissen und es erneut versuchen können.
        if (phase === null || (dismissedRef.current && phase !== 'failed')) {
            toastRef.current?.dismissToast(noticeKey)
            return
        }
        if (noticeUpForRef.current !== null && noticeUpForRef.current !== noticeKey) {
            toastRef.current?.dismissToast(noticeUpForRef.current)
        }
        noticeUpForRef.current = noticeKey
        const view = stopNoticeFor(phase, { force, retry: force }, tRef.current)
        addToastRef.current({
            key: noticeKey,
            title: view.title,
            body: phase === 'failed' && detail ? detail : view.body,
            sessionId: '',
            url: '',
            action: view.action,
            durationMs: view.durationMs,
        })
    }, [phase, detail, noticeKey, force])
    // Stand der Hinweis und jetzt nicht mehr: weggeklickt oder abgelaufen. Beim Lesen der Liste
    // erkannt, damit er nicht in derselben Runde gleich wieder aufgestellt wird.
    const noticeIsUp = toast?.toasts.some((item) => item.key === noticeKey) ?? false
    const wasUpRef = useRef(false)
    if (wasUpRef.current && !noticeIsUp) {
        if (pressedOnNoticeRef.current) pressedOnNoticeRef.current = false
        else dismissedRef.current = true
    }
    wasUpRef.current = noticeIsUp

    // Mit der Ansicht der Session weg: der Stopp selbst läuft im Hub weiter, sein Ergebnis ist der Zustand der Session.
    useEffect(() => () => {
        attemptRef.current += 1
        toastRef.current?.dismissToast(noticeKeyRef.current)
    }, [])

    return {
        phase,
        busy: stopIsUnderWay(phase),
        stop,
        force,
    }
}
