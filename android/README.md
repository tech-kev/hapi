# HAPI Android app (fork)

Native Android client for the fork's hub (Kotlin, Jetpack Compose).

- **applicationId**: `de.techkev.hapi` (flavor `prod`, "HAPI") and
  `de.techkev.hapi.dev` (flavor `dev`, "HAPI Dev", hub prefill
  `http://127.0.0.1:3007`). Both install side by side and next to the official
  app (`run.hapi.companion`).
- **minSdk** 26 · **target/compileSdk** 36 · JDK 17+ (CI uses 21).
- Code namespace stays `app.hapi.companion`; modules `:app`, `:core:protocol`
  (wire types, chat reducer), `:core:data` (HTTP, SSE, stores).

## Sign-in

The app signs in with the hub's admin account (hub URL, username, password;
`POST /api/auth/login`). It stores only the refresh token and the current JWT,
encrypted with the Android Keystore (`EncryptedPrefsCredentialStore`), never
the password. A 401 refreshes the JWT once (`POST /api/auth/refresh`); a
rejected refresh token (logout, password change, expiry) returns to the
sign-in screen. Sign-out revokes the refresh token on the hub.

With two-factor sign-in on, the hub answers the password with 401
`totp_required`; the screen then asks for the authenticator code (or a
recovery code) and sends the login again. The password stays in memory only
for that step.

"Sign in with a passkey" uses Credential Manager (Android 9+). The RP ID is the
hub's domain, so the hub URL must be a domain over HTTPS. Passkeys are created
in the web app (Settings → Account) and reach the phone through the password
manager's sync. The hub serves `/.well-known/assetlinks.json` for
`de.techkev.hapi` and `de.techkev.hapi.dev` with the release signing
certificate; a build signed with another key needs `HAPI_ANDROID_CERT_SHA256`
on the hub.

HTTPS is required, except for loopback hubs in the dev flavor
(`127.0.0.1`, `localhost`, `10.0.2.2`; see
`app/src/dev/res/xml/network_security_config.xml`). On a phone, reach the dev
hub with `adb reverse tcp:3007 tcp:3007` or use an HTTPS URL.

## Push

Push goes directly through FCM from the hub (`HAPI_ANDROID_PUSH=fcm`,
`FCM_SERVICE_ACCOUNT_PATH`). The app registers its token with
`POST /api/devices/register`. Firebase is enabled only when
`app/google-services.json` exists (gitignored); the release workflow writes it
from the `ANDROID_GOOGLE_SERVICES_JSON` secret. Without it the app builds and
runs Firebase-free and reports push as unavailable.

## Build and test

```bash
./gradlew :core:protocol:test :core:data:testDebugUnitTest :app:testProdDebugUnitTest
./gradlew :app:lintProdDebug :app:assembleProdDebug :app:assembleDevDebug
```

Visual specimens (Roborazzi): `./gradlew :app:recordRoborazziProdDebug`.

## Release signing

Release builds are signed when these are set (gradle property, environment,
or `android/local.properties`):

| Property | Environment |
|---|---|
| `hapiUploadKeystore` | `HAPI_UPLOAD_KEYSTORE` (PKCS12 path) |
| `hapiUploadKeystorePassword` | `HAPI_UPLOAD_KEYSTORE_PASSWORD` |
| `hapiUploadKeyAlias` | `HAPI_UPLOAD_KEY_ALIAS` |

The `release` workflow decodes `ANDROID_KEYSTORE_BASE64` and uses
`ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS`, builds `prodRelease` and
`devRelease`, verifies both signatures and attaches `hapi-android.apk` and
`hapi-android-dev.apk` to the GitHub release. Without a keystore, release
builds stay unsigned.
