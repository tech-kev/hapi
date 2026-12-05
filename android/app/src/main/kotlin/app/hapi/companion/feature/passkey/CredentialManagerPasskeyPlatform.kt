package app.hapi.companion.feature.passkey

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException

/**
 * [PasskeyPlatform] over Jetpack Credential Manager (restored from the removed
 * upstream passkey feature, sign-in only). The RP ID is the hub's domain; the
 * hub serves `/.well-known/assetlinks.json` for this app's package and
 * signing certificate, which Credential Manager checks. Passkeys need
 * Android 9+ (API 28).
 */
class CredentialManagerPasskeyPlatform(private val activity: Activity) : PasskeyPlatform {

    private val manager: CredentialManager = CredentialManager.create(activity)

    override suspend fun getPasskey(requestJson: String): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            throw PasskeyCeremonyException.Unavailable("Passkeys require Android 9 or newer")
        }
        val result = try {
            manager.getCredential(
                activity,
                GetCredentialRequest(listOf(GetPublicKeyCredentialOption(requestJson))),
            )
        } catch (_: GetCredentialCancellationException) {
            throw PasskeyCeremonyException.Cancelled()
        } catch (_: NoCredentialException) {
            throw PasskeyCeremonyException.NoCredential()
        } catch (e: GetCredentialProviderConfigurationException) {
            throw PasskeyCeremonyException.Unavailable(e.errorMessage?.toString())
        } catch (e: GetCredentialUnsupportedException) {
            throw PasskeyCeremonyException.Unavailable(e.errorMessage?.toString())
        } catch (e: GetCredentialException) {
            throw PasskeyCeremonyException.Failed(e.errorMessage?.toString() ?: e.type)
        }
        val credential = result.credential as? PublicKeyCredential
            ?: throw PasskeyCeremonyException.Failed("Unexpected credential type: ${result.credential.type}")
        return credential.authenticationResponseJson
    }
}

/** The hosting [Activity] behind a (possibly wrapped) Compose context, or null. */
tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
