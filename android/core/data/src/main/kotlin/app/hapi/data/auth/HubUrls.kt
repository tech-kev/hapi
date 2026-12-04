package app.hapi.data.auth

import java.net.URI
import java.net.URISyntaxException

/**
 * Hub base-URL normalization (HTTPS; HTTP only for loopback). Credentials, registries, and clients key hubs by
 * the normalized **origin** so `https://Hub.example/`, `https://hub.example`
 * and `https://hub.example:443/foo` all address the same account (web
 * reference: the `hapi_access_token::<baseUrl>` localStorage key scheme,
 * `docs/api/client-contract/auth.md#credential-storage-guidance`).
 */
object HubUrls {

    /** Hosts reachable over plain `http` (this device / the emulator host). */
    val LOOPBACK_HOSTS: Set<String> = setOf("127.0.0.1", "localhost", "[::1]", "::1", "10.0.2.2")

    /**
     * Normalizes [raw] to its origin: lowercase `scheme://host`, explicit port
     * only when non-default, no path/query/fragment, no trailing slash.
     * Returns null for anything that is not a valid absolute HTTPS URL.
     * Plain `http` is accepted only for loopback hubs ([LOOPBACK_HOSTS]): the
     * dev build talks to `http://127.0.0.1:3007`, and its network security
     * config allows cleartext for exactly those hosts (release builds deny all
     * cleartext, so such a URL simply fails to connect there).
     */
    fun normalize(raw: String): String? {
        val uri = try {
            URI(raw.trim())
        } catch (_: URISyntaxException) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        // URI.host is null for malformed authorities; IPv6 literals keep their brackets.
        val host = uri.host?.lowercase()?.takeIf { it.isNotBlank() } ?: return null
        when (scheme) {
            "https" -> Unit
            "http" -> if (host !in LOOPBACK_HOSTS) return null
            else -> return null
        }
        val hostForOrigin = if (host.contains(':') && !host.startsWith('[')) "[$host]" else host
        val defaultPort = if (scheme == "https") 443 else 80
        val port = uri.port
        return if (port == -1 || port == defaultPort) {
            "$scheme://$hostForOrigin"
        } else {
            "$scheme://$hostForOrigin:$port"
        }
    }
}
