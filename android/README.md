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

## Terminal

Chat ⋯ → "Terminal" (active sessions whose host reports terminal support)
opens the remote shell over the hub's Socket.IO `/terminal` namespace, like
the web terminal. `feature/terminal/` holds a pure-Kotlin VT emulator, a
minimal Socket.IO v5 client over OkHttp (WebSocket only, no extra
dependency) and the screen (command and direct input, quick keys, font
steps). The handshake carries the sign-in JWT; when the hub refuses it, the
next attempt exchanges the refresh token first (`HubSession.socketToken`).
Ported from upstream PR #2187. The chat-embedded agent PTY panel (#2188) is
not ported: Claude sessions in this fork never run in PTY mode.

## Tasks and scheduled stop

The clock panel offers "Später senden / Wiederholen / Warteschlange" like the
web (SOF-107): repeat and queue create session tasks
(`/api/sessions/:id/tasks`), "Verlauf" shows their runs. The task bar above
the queued messages pauses, resumes, runs, edits (in a dialog) and deletes
them. Chat ⋮ → "Stopp planen…" arms a scheduled stop by time or plan limit
(`/api/sessions/:id/scheduled-stop`); a chip under the header shows it.
Both follow their SSE events (`session-tasks-changed`,
`scheduled-stop-changed`) on the chat's session pipe. Code:
`feature/chat/tasks/`, `feature/chat/stop/`.

## Weak networks

Ported from upstream #2802 (SOF-134): REST and SSE clients send HTTP/2 pings
every 20 s, prefer IPv4 addresses, and drop pooled connections on a network
change or after more than 30 s in the background. REST calls carry graded
call timeouts like the web (`HapiCallTimeouts`: messages 20 s, writes 30 s,
archive/delete 120 s, visibility 5 s; uploads, spawn/resume/reopen/clear and
fork/branch/rewind wait without limit). Visibility reports track at most the
global and the open session pipe, read-state PUTs are throttled to one per
session every 5 s, gap resyncs run through a deduplicating queue
(`GapResyncQueue`, 3 at a time), and window snapshots are written debounced.
The chat shows an offline banner, a "syncing" pill, upload progress on
attachment chips, and retries a failed cold open with backoff. Fallback hub
URLs (`HubEndpointRouter`) are not ported.

## Subagent rows

Like the web (SOF-210), the window pages the main thread only (`thread=main`
on `/messages` and `/context`). Subagent rows (`isSidechain` with
`parentToolUseId`) arrive live over SSE and get their own budget in
`MessageWindowLogic` (100 per agent, at most 3000, only while the Agent call
is in the window); they never move cursors or `hasMore` and are not written
to snapshots. Opening the process of an Agent card without steps fetches that
agent's newest rows (`MessagesQuery.Subagent`, `MessageWindowStore.loadSubagentMessages`).

The status panel opens a background agent's output on its own page
(`AgentOutputScreen`). `AgentOutputController` reads those rows from the hub
itself and polls while the agent runs, so it works without the Agent card in
the window.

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
