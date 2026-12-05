/**
 * SOF-80: Benachrichtigungen einer Session zurückziehen, sobald sie gelesen ist.
 *
 * Der Hub schickt der Android-App daraufhin ein stilles `dismiss` per FCM (nur
 * wenn seit dem letzten Lesen etwas gemeldet wurde). Web-Push-Benachrichtigungen
 * dieses Browsers schließen wir direkt über den Service Worker.
 */
type ViewedSender = (sessionId: string) => Promise<unknown>

let sender: ViewedSender | null = null

export function configureSessionViewedReporter(send: ViewedSender): () => void {
    sender = send
    return () => {
        if (sender === send) sender = null
    }
}

/** Schließt die Web-Push-Benachrichtigungen dieses Browsers für die Session. */
export async function closeSessionNotifications(sessionId: string): Promise<void> {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
    const registration = await navigator.serviceWorker.getRegistration()
    if (!registration || typeof registration.getNotifications !== 'function') return
    const notifications = await registration.getNotifications()
    for (const notification of notifications) {
        const data = notification.data as { sessionId?: unknown } | null | undefined
        if (data?.sessionId === sessionId) notification.close()
    }
}

/**
 * Die Session wird gerade bis zum Ende angezeigt. Best effort: Fehler (offline,
 * Hub ohne Endpunkt) bleiben folgenlos, die nächste Ansicht meldet erneut.
 */
export function reportSessionViewed(sessionId: string): void {
    if (!sessionId) return
    void closeSessionNotifications(sessionId).catch(() => {})
    const send = sender
    if (!send) return
    void send(sessionId).catch(() => {})
}
