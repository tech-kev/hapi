package app.hapi.protocol.wire

import kotlinx.serialization.Serializable

/**
 * `ForceStopResponseSchema` (`shared/src/schemas.ts`): what the hub did to a
 * session an abort did not stop or cannot reach. [outcome] stays a raw
 * string; see [ForceStopOutcome].
 */
@Serializable
data class ForceStopResponse(
    val ok: Boolean = true,
    val outcome: String,
)

/** The `outcome` values of [ForceStopResponse]. */
object ForceStopOutcome {
    /** The session was not running. */
    const val ALREADY_IDLE = "already-idle"

    /** One more abort did it; the process is still there. */
    const val ABORTED = "aborted"

    /** The Runner ended the process; the session is offline until its next message. */
    const val KILLED = "killed"

    /** The hub could not end it and only marked the session stopped. */
    const val DETACHED = "detached"
}
