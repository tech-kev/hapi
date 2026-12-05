# Authentication

This fork has **one admin account** per hub and two kinds of credentials:

| Who | Credential | Where it is accepted |
|---|---|---|
| Web UI, Android app | admin username + password → JWT (4 h) + refresh token | `/api/*`, SSE, `/terminal` |
| CLI, runner | `CLI_API_TOKEN` | `/cli/*` and the `/cli` Socket.IO namespace only |

## Create or change the account

Run on the hub host, as the user the hub runs as and with the hub's
`HAPI_HOME` (works while the hub is stopped):

```bash
hapi setup                                   # interactive: username, password twice (min. 12 chars)
hapi setup --reset-password                  # keep the username, new password
printf '%s\n' "$PW" | hapi setup --username admin --password-stdin   # scripts
```

Until an account exists, login answers `503 setup_required` and the web/app
sign-in screens show a hint to run `hapi setup`.

## Two-factor sign-in and passkeys

Settings → General → Account has two optional factors:

- **TOTP:** after the password, login also asks for the 6-digit code of an
  authenticator app. Setup shows a QR code and ten one-time recovery codes;
  a recovery code works in place of the app code. Each code works once.
- **Passkeys:** sign-in without password or code (the passkey checks the
  user itself). The relying party is the hub's own domain, so passkeys only
  work when the hub is opened under a domain over HTTPS (or `localhost`), not
  by LAN IP. A passkey belongs to the domain it was created on.

Turning TOTP on or off, new recovery codes and adding a passkey need the
password again.

Emergency access from the hub host (signs out every client, keeps the password):

```bash
hapi setup --disable-2fa        # authenticator lost
hapi setup --remove-passkeys    # remove every passkey
```

The Android app uses passkeys of the hub's domain through Credential Manager.
For that the hub serves `/.well-known/assetlinks.json` for the fork's app ids
and release signing certificate. Override with `HAPI_ANDROID_CERT_SHA256`
(SHA-256 fingerprints, comma separated) and `HAPI_ANDROID_PACKAGES` for a build
signed with another key.

## Login endpoints

- `POST /api/auth/login` `{ username, password }` → `{ token, refreshToken, user }`
- `POST /api/auth/refresh` `{ refreshToken }` → `{ token, user }`
- `POST /api/auth/logout` `{ refreshToken }` revokes that refresh token
- `POST /api/auth/password` (JWT) `{ currentPassword, newPassword }` revokes all
  refresh tokens and returns a new one for the caller
- `GET /api/auth/status` → `{ setupRequired, passkeys }`
- With TOTP on, `POST /api/auth/login` needs `totpCode` (6 digits or a recovery
  code); without it the answer is 401 `totp_required`, a wrong one 401 `invalid_totp`
- `POST /api/auth/passkey/login/options` → WebAuthn request options;
  `POST /api/auth/passkey/login/verify` `{ response, client? }` → `{ token, refreshToken, user }`
- (JWT) `GET /api/auth/factors`, `POST /api/auth/totp/setup|enable|disable|recovery-codes`,
  `POST /api/auth/passkeys/register/options|verify`, `DELETE /api/auth/passkeys/:id`
- `GET /api/auth/sessions` (JWT) → `{ sessions: [{ id, client, createdAt, lastUsedAt, expiresAt, current }] }`,
  one entry per signed-in browser or app
- `DELETE /api/auth/sessions/:id` (JWT) signs that client out
- `DELETE /api/auth/sessions` (JWT) signs out every client, the caller included

Every web JWT carries the id of the sign-in (refresh token) it came from as
`sid`. The hub rejects a JWT whose sign-in no longer exists, so logout, signing
a device out and a password change take effect immediately, not after the
JWT's 4 hours. Bodies on `/api/auth/*` are limited to 16 KB, and every login
request counts against the rate limit, also malformed ones.

Login is rate limited per client address (with a doubling lockout after
repeated failures) and answers wrong usernames and passwords identically.
Behind a reverse proxy set `HAPI_TRUST_PROXY=1` so `X-Forwarded-For` is used.
Its first entry comes from the client and can be forged, so if the outermost
proxy sets a trusted header with the real client address, name it in
`HAPI_CLIENT_IP_HEADER` (behind Cloudflare: `HAPI_CLIENT_IP_HEADER=cf-connecting-ip`).
That header wins over `X-Forwarded-For`. Without either setting every client
shares the proxy's address and one attacker can lock everyone out of new logins
(already signed-in clients keep working through their refresh tokens).

Refresh tokens are stored hashed in the hub database and expire after 90 days
without use, and at the latest 365 days after sign-in. The password is never
stored by web or app. Settings → General → Account lists the signed-in devices
and can sign each of them out.

The SSE stream sends its JWT as `?token=` (EventSource cannot set headers).
The hub's request log replaces that value with `<redacted>`. A reverse proxy in
front of the hub logs full URLs by default; switch its access log off for the
hub or strip the query string there.

There is only the `default` namespace; `CLI_API_TOKEN:<namespace>` suffixes are
refused.
