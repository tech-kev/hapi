package app.hapi.companion.feature.passkey

/**
 * Platform passkey ceremony seam. Production is
 * [CredentialManagerPasskeyPlatform] (needs an Activity); JVM tests script a
 * fake. Takes the hub's WebAuthn request options JSON and returns the
 * platform's `AuthenticationResponseJSON`, or throws [PasskeyCeremonyException].
 */
interface PasskeyPlatform {
    /** `PublicKeyCredentialRequestOptionsJSON` → `AuthenticationResponseJSON`. */
    suspend fun getPasskey(requestJson: String): String
}

/** Platform ceremony failures, normalized away from Credential Manager types. */
sealed class PasskeyCeremonyException(message: String?) : Exception(message) {
    /** The user dismissed the sheet: silent, not an error. */
    class Cancelled : PasskeyCeremonyException("cancelled")

    /** No passkey on this device for the hub's domain. */
    class NoCredential : PasskeyCeremonyException("no credential")

    /** No passkey provider / unsupported device configuration. */
    class Unavailable(message: String?) : PasskeyCeremonyException(message)

    /** Anything else the provider reported. */
    class Failed(message: String?) : PasskeyCeremonyException(message)
}
