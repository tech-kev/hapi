package app.hapi.companion.fcm

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import androidx.test.core.app.ApplicationProvider
import app.hapi.data.push.PushPayload
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * SOF-80: [PushNotifications.cancelSession] entfernt genau die Benachrichtigungen
 * einer Session (jeder Typ, auch mit Tag vom Hub) und lässt andere Sessions und
 * laufende Aktionszustände (Allow/Deny wird gerade gesendet) stehen.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PushNotificationsCancelSessionTest {

    private val context: Application = ApplicationProvider.getApplicationContext()
    private val manager: NotificationManager
        get() = context.getSystemService(NotificationManager::class.java)

    @Before
    fun setUp() {
        shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        NotificationChannels.ensureCreated(context)
    }

    private fun push(type: String, sessionId: String, vararg extra: Pair<String, String>) {
        val data = mutableMapOf(
            "type" to type,
            "sessionId" to sessionId,
            "title" to "Title",
            "body" to "Body",
            "contractVersion" to "1",
        )
        extra.forEach { (key, value) -> data[key] = value }
        PushNotifications.show(context, PushPayload.parse(data)!!)
    }

    private fun activeTags(): Set<String?> = manager.activeNotifications.map { it.tag }.toSet()

    @Test
    fun cancelsEveryNotificationOfTheSessionOnly() {
        push("ready", SESSION)
        push("permission-request", SESSION, "requestId" to "req-1")
        push("model-error", SESSION, "tag" to "model-error-$SESSION-evt-1")
        push("ready", OTHER)
        assertEquals(4, manager.activeNotifications.size)

        PushNotifications.cancelSession(context, SESSION)

        assertEquals(setOf("ready-$OTHER"), activeTags())
    }

    @Test
    fun keepsAnInProgressActionState() {
        push("ready", SESSION)
        PushNotifications.showActionProgress(
            context,
            tag = "permission-request-$SESSION",
            sessionId = SESSION,
            channelId = PushPayload.CHANNEL_PERMISSION_REQUESTS,
            title = "Title",
            text = "Sending",
        )

        PushNotifications.cancelSession(context, SESSION)

        assertEquals(setOf("permission-request-$SESSION"), activeTags())
    }

    @Test
    fun unknownSessionCancelsNothing() {
        push("ready", SESSION)

        PushNotifications.cancelSession(context, OTHER)

        assertEquals(setOf("ready-$SESSION"), activeTags())
    }

    private companion object {
        const val SESSION = "11111111-2222-3333-4444-555555555555"
        const val OTHER = "99999999-8888-7777-6666-555555555555"
    }
}
