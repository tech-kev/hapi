package app.hapi.companion.feature.chat

import app.hapi.data.api.ApiError
import app.hapi.protocol.catalog.ClaudeEfforts
import app.hapi.protocol.catalog.ClaudeModels
import app.hapi.protocol.wire.HubSettingsResponse
import app.hapi.protocol.wire.objOrNull
import app.hapi.protocol.wire.stringOrNull
import java.util.Locale
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Small pure helpers behind the SOF-99 chat parity features (web twins
 * named per function), kept out of [ChatViewModel] so they unit-test alone.
 */

/**
 * The web's "session header metadata" toggles (Settings → Display), read
 * from the shared web settings (SOF-16, key `hapi-session-header-metadata`).
 * Only the toggles the app's chat header honors; defaults match the web.
 */
data class SessionHeaderPrefs(
    val cost: Boolean = true,
    val model: Boolean = true,
    val reasoning: Boolean = true,
    val showLabels: Boolean = true,
) {
    companion object {
        const val STORAGE_KEY = "hapi-session-header-metadata"

        /** Web `parseSessionHeaderMetadata`: per-key booleans, anything else → default. */
        fun parse(raw: String?): SessionHeaderPrefs {
            if (raw.isNullOrBlank()) return SessionHeaderPrefs()
            val obj = try {
                Json.parseToJsonElement(raw) as? JsonObject
            } catch (_: Exception) {
                null
            } ?: return SessionHeaderPrefs()
            fun flag(key: String, fallback: Boolean): Boolean {
                val value = obj[key] as? JsonPrimitive ?: return fallback
                if (value.isString) return fallback
                return value.content.toBooleanStrictOrNull() ?: fallback
            }
            val defaults = SessionHeaderPrefs()
            return SessionHeaderPrefs(
                cost = flag("cost", defaults.cost),
                model = flag("model", defaults.model),
                reasoning = flag("reasoning", defaults.reasoning),
                showLabels = flag("showLabels", defaults.showLabels),
            )
        }
    }
}

/** Web `formatSessionCost`: `<$0.01`, `$1.23`, `$123`. */
fun formatSessionCost(usd: Double): String = when {
    usd < 0.01 -> "<$0.01"
    usd >= 100 -> "$" + String.format(Locale.US, "%.0f", usd)
    else -> "$" + String.format(Locale.US, "%.2f", usd)
}

/** Header model label: the Claude preset name, else the raw id; `auto`/`default`/blank → null. */
fun headerModelLabel(model: String?): String? {
    val trimmed = model?.trim().orEmpty()
    if (trimmed.isEmpty() || trimmed == "auto" || trimmed == "default") return null
    return ClaudeModels.label(trimmed) ?: trimmed
}

/** Header effort label (`High`, `XHigh`); `auto`/`default`/blank → null. */
fun headerEffortLabel(effort: String?): String? {
    val normalized = effort?.trim()?.lowercase().orEmpty()
    if (normalized.isEmpty() || normalized == "auto" || normalized == "default") return null
    return ClaudeEfforts.LABELS[normalized] ?: normalized.replaceFirstChar { it.uppercaseChar() }
}

/**
 * A short, human error line for snackbars and inline rows: the hub's JSON
 * `error` text, else `HTTP <status>` — never a raw (HTML) body.
 */
fun shortErrorMessage(error: Throwable): String? {
    if (error is ApiError) {
        val parsed = error.body?.let { body ->
            try {
                Json.parseToJsonElement(body).objOrNull
            } catch (_: Exception) {
                null
            }
        }
        val message = parsed?.get("error").stringOrNull?.trim()?.takeIf { it.isNotEmpty() }
        return message?.take(MAX_ERROR_LENGTH) ?: "HTTP ${error.status}"
    }
    return error.message?.lineSequence()?.firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }?.take(MAX_ERROR_LENGTH)
}

private const val MAX_ERROR_LENGTH = 200

/** `CONTEXT_RESET_MESSAGE` (`shared/src/messages.ts`). */
private const val CONTEXT_RESET_MESSAGE = "Context was reset"

/**
 * Web `isContextResetEventContent` (SOF-81): the stored agent event a
 * successful `/clear` leaves — `{role:'agent', content:{type:'event',
 * data:{type:'message', message:'Context was reset'}}}`, also inside the
 * `message` / `data.message` / `payload.message` envelopes.
 */
fun isContextResetEventContent(value: JsonElement?): Boolean {
    val record = unwrapRoleWrappedRecord(value) ?: return false
    if (record["role"].stringOrNull != "agent") return false
    val content = record["content"].objOrNull ?: return false
    if (content["type"].stringOrNull != "event") return false
    val data = content["data"].objOrNull ?: return false
    if (data["type"].stringOrNull != "message") return false
    val message = data["message"].stringOrNull ?: return false
    return message == CONTEXT_RESET_MESSAGE || message.startsWith("$CONTEXT_RESET_MESSAGE.")
}

private fun isRoleWrappedRecord(value: JsonElement?): Boolean {
    val obj = value.objOrNull ?: return false
    return obj["role"].stringOrNull != null && obj.containsKey("content")
}

private fun unwrapRoleWrappedRecord(value: JsonElement?): JsonObject? {
    if (isRoleWrappedRecord(value)) return value.objOrNull
    val obj = value.objOrNull ?: return null
    obj["message"].takeIf(::isRoleWrappedRecord)?.let { return it.objOrNull }
    obj["data"].objOrNull?.get("message")?.takeIf(::isRoleWrappedRecord)?.let { return it.objOrNull }
    obj["payload"].objOrNull?.get("message")?.takeIf(::isRoleWrappedRecord)?.let { return it.objOrNull }
    return null
}

/**
 * Notification mutes (SOF-39, web `useNotificationMutes`): durations like
 * Telegram; null = until turned off.
 */
object ChatMute {
    enum class Duration(val ms: Long?) {
        OneHour(60 * 60_000L),
        EightHours(8 * 60 * 60_000L),
        OneDay(24 * 60 * 60_000L),
        OneWeek(7 * 24 * 60 * 60_000L),
        Forever(null),
    }

    /** A mute entry is on when it never ends (null) or ends in the future. */
    fun isActive(entries: Map<String, Long?>?, key: String, now: Long): Boolean {
        if (entries == null || !entries.containsKey(key)) return false
        val until = entries[key]
        return until == null || until > now
    }

    /** Web `isSessionMutedDirectly`. */
    fun isSessionMutedDirectly(settings: HubSettingsResponse?, sessionId: String, now: Long): Boolean =
        isActive(settings?.mutedSessions, sessionId, now)

    /** Web `isSessionMuted`: directly, or through a muted folder containing [path]. */
    fun isSessionMuted(settings: HubSettingsResponse?, sessionId: String, path: String?, now: Long): Boolean {
        if (isSessionMutedDirectly(settings, sessionId, now)) return true
        if (path.isNullOrEmpty()) return false
        return settings?.mutedFolders.orEmpty().any { (folder, _) ->
            folderContains(folder, path) && isActive(settings?.mutedFolders, folder, now)
        }
    }

    /** Web `folderContains`: the folder itself or anything below it. */
    fun folderContains(folder: String, path: String): Boolean {
        val root = if (folder.length > 1) folder.trimEnd('/') else folder
        if (root.isEmpty()) return false
        return path == root || path.startsWith(if (root == "/") "/" else "$root/")
    }
}
