package app.hapi.companion.feature.pairing

import app.hapi.protocol.wire.AuthResponse
import app.hapi.protocol.wire.HubHealthResponse

/**
 * The unauthenticated endpoints sign-in needs, as a seam so
 * [PairingViewModel] is unit-testable without OkHttp. Production adapts
 * `HapiApi` (see `AppGraph.pairingClientFactory`); both methods throw
 * `ApiError` on non-2xx and `IOException` when the hub is unreachable.
 */
interface PairingClient {
    /** `GET /health` — reachability + `protocolVersion` probe. */
    suspend fun health(): HubHealthResponse

    /**
     * `POST /api/auth/login` — JWT + refresh token; 401 wrong credentials,
     * 429 rate limited, 503 `setup_required` when the hub has no account.
     * With TOTP on, 401 `totp_required` (no code) or `invalid_totp`.
     */
    suspend fun login(username: String, password: String, totpCode: String? = null): AuthResponse

    /** `POST /api/auth/passkey/login/options` — WebAuthn request options JSON. */
    suspend fun passkeyLoginOptions(): String

    /** `POST /api/auth/passkey/login/verify` — assertion JSON in, JWT + refresh token out. */
    suspend fun passkeyLoginVerify(authenticationResponseJson: String): AuthResponse
}

/** Builds a [PairingClient] for one candidate hub (normalized origin). */
fun interface PairingClientFactory {
    fun create(hubUrl: String): PairingClient
}
