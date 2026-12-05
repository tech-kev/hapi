import {
    browserSupportsWebAuthn,
    startAuthentication,
    startRegistration,
    type PublicKeyCredentialCreationOptionsJSON,
    type PublicKeyCredentialRequestOptionsJSON
} from '@simplewebauthn/browser'
import type { ApiClient } from '@/api/client'
import type { AuthResponse } from '@/types/api'
import type { PasskeySummary } from '@hapi/protocol'

/** Passkeys need WebAuthn in a secure context (HTTPS or localhost). */
export function passkeysSupported(): boolean {
    return typeof window !== 'undefined' && window.isSecureContext && browserSupportsWebAuthn()
}

/** The user closed the browser's passkey dialog (or it timed out). */
function isCancellation(error: unknown): boolean {
    return error instanceof Error && (error.name === 'NotAllowedError' || error.name === 'AbortError'
        || (error as { code?: string }).code === 'ERROR_CEREMONY_ABORTED')
}

/** Passkey sign-in; null when the user cancelled the dialog. */
export async function signInWithPasskey(api: ApiClient): Promise<AuthResponse | null> {
    const optionsJSON = await api.passkeyLoginOptions() as unknown as PublicKeyCredentialRequestOptionsJSON
    let response: unknown
    try {
        response = await startAuthentication({ optionsJSON })
    } catch (error) {
        if (isCancellation(error)) return null
        throw error
    }
    return await api.passkeyLoginVerify(response)
}

/** Creates a passkey for this hub; null when the user cancelled the dialog. */
export async function registerPasskey(api: ApiClient, currentPassword: string, name: string): Promise<PasskeySummary | null> {
    const optionsJSON = await api.passkeyRegisterOptions(currentPassword) as unknown as PublicKeyCredentialCreationOptionsJSON
    let response: unknown
    try {
        response = await startRegistration({ optionsJSON })
    } catch (error) {
        if (isCancellation(error)) return null
        throw error
    }
    return (await api.passkeyRegisterVerify(response, name)).passkey
}
