import { resolveFcmConfig, type FcmConfig, type FcmSettings } from './fcmConfig'

export type AndroidPushSettings = FcmSettings & {
    androidPushMode: string | null
}

export type AndroidPushConfig =
    | { mode: 'off'; reason: string }
    | { mode: 'fcm'; fcm: FcmConfig }

export function resolveAndroidPushConfig(settings: AndroidPushSettings): AndroidPushConfig {
    // Only direct FCM or off: nothing leaves the hub without explicit configuration.
    // `auto` (unset) means FCM when a service account is configured, otherwise off.
    const mode = settings.androidPushMode?.trim().toLowerCase() || 'auto'
    if (mode === 'off') return { mode, reason: 'androidPushMode=off' }
    if (!['auto', 'fcm'].includes(mode)) {
        return { mode: 'off', reason: `Unsupported androidPushMode: ${mode} (use fcm or off)` }
    }
    if (mode === 'auto' && !settings.fcmServiceAccountPath?.trim()) {
        return { mode: 'off', reason: 'No FCM service account configured (set FCM_SERVICE_ACCOUNT_PATH)' }
    }
    try {
        const fcm = resolveFcmConfig(settings)
        if (fcm) return { mode: 'fcm', fcm }
    } catch {
        // Do not echo the JSON/parser error: it may contain private key material.
        return { mode: 'off', reason: 'Cannot load FCM service account; check FCM_SERVICE_ACCOUNT_PATH' }
    }
    return { mode: 'off', reason: 'Missing or invalid FCM service account; check FCM_SERVICE_ACCOUNT_PATH' }
}
