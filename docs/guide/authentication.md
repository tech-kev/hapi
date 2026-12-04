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

## Login endpoints

- `POST /api/auth/login` `{ username, password }` → `{ token, refreshToken, user }`
- `POST /api/auth/refresh` `{ refreshToken }` → `{ token, user }`
- `POST /api/auth/logout` `{ refreshToken }` revokes that refresh token
- `POST /api/auth/password` (JWT) `{ currentPassword, newPassword }` revokes all
  refresh tokens and returns a new one for the caller
- `GET /api/auth/status` → `{ setupRequired }`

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
without use. The password is never stored by web or app.

There is only the `default` namespace; `CLI_API_TOKEN:<namespace>` suffixes are
refused.
