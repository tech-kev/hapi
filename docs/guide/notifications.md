# Notifications

This fork knows exactly two push channels. Both are off until configured, and nothing
is sent to third-party relays.

| Channel | Clients | Configuration |
|---|---|---|
| **Web Push** (VAPID) | Browsers / installed PWA | Always available. The hub generates VAPID keys in `HAPI_HOME` on first start. Optional `VAPID_SUBJECT` (`mailto:` or `https:` contact). |
| **Android (direct FCM)** | The fork's own Android app (`de.techkev.hapi`, `de.techkev.hapi.dev`) | `FCM_SERVICE_ACCOUNT_PATH=/path/to/service-account.json`, `HAPI_ANDROID_PUSH=fcm` (default `auto`: FCM when a service account is configured, otherwise off). |

Removed compared to upstream: Telegram bot, ServerChan, the official push relay
(`push.hapi.run`) and iOS/APNs.

## What triggers a notification

- the agent finished a turn and is waiting (ready)
- a permission request needs an answer
- the agent asks a question (input request)
- a model / provider error

Each Android device can filter these events in the app settings. When a browser tab of the
same hub is visible, the web app shows an in-app toast instead of a system notification.

## Web Push

1. Open the web app over HTTPS (or `http://localhost`) — browsers only allow push in a
   secure context.
2. Allow notifications when asked (Settings → Notifications).

## Android (FCM)

1. Create a Firebase project with the Android apps `de.techkev.hapi` and
   `de.techkev.hapi.dev` and a service account with the *Firebase Cloud Messaging API*
   permission.
2. Put the service-account JSON on the hub host (readable by the hub user only) and set
   `FCM_SERVICE_ACCOUNT_PATH` and `HAPI_ANDROID_PUSH=fcm` in the hub environment.
3. Sign in with the app; it registers its FCM token at `POST /api/devices/register`.

The hub logs `[Hub] Android push: fcm (project: …)` on start, or `off (<reason>)`.
