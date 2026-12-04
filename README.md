# HAPI (tech-kev fork)

A lean, self-hosted HAPI for **Claude Code only**: run Claude Code sessions on
your own machines and keep working on them from a browser or the Android app.

> **This is a fork** of [tiann/hapi](https://github.com/tiann/hapi), trimmed
> for a single operator. It is not the official HAPI and is not supported by
> its maintainers. Official apps, the hosted relay and `hapi.run` services are
> not used. What was removed and why is recorded in [docs/FORK.md](docs/FORK.md).

![Login](screenshots/login.png)

## What it does

- **Claude Code sessions** started, resumed and controlled remotely (YOLO and
  the other Claude permission modes, model and effort).
- **Conversation tools:** fork, branch, rewind, export, scratchlist,
  session-attached jobs for long-running work.
- **Workspace views:** file browser, git status/diff, web terminal.
- **Notifications:** Web Push in the browser, direct FCM to the own Android app.
- **One admin account:** username + password (Argon2id), refresh tokens for
  web and app, rate-limited login, password change and sign-out.

Removed compared to upstream: other agents (Codex, Cursor, OpenCode, Grok,
Kimi, Copilot, Antigravity, Pi, DSH, Gemini), iOS, relay/tunnel, passkeys,
token/QR pairing, Telegram and other notification channels, peers and
session groups, the A2A work graph, voice assistant and dictation.
Sessions created with removed agents stay readable but cannot be resumed.

## Install and operate

Production runs as systemd units with versioned releases, promotion with
backups and rollback: see **[ops/README.md](ops/README.md)**.

In short, on the hub host:

```bash
hapi hub                 # API + web UI (HAPI_HOME, port from the environment)
hapi setup               # create the admin account (works with the hub stopped)
hapi runner start-sync   # runs Claude Code sessions on this machine
```

`CLI_API_TOKEN` only authenticates the CLI and runner (`/cli`); web and app
sign in with the admin account.

## Android app

Releases attach signed APKs: `hapi-android.apk` (`de.techkev.hapi`) and
`hapi-android-dev.apk` (`de.techkev.hapi.dev`, "HAPI Dev", prefilled with the
dev hub). Both install next to each other and next to the official app.
With [Obtainium](https://github.com/ImranR98/Obtainium), add
`https://github.com/tech-kev/hapi` and filter assets by `hapi-android\.apk$`
(or `hapi-android-dev\.apk$`). Details: [android/README.md](android/README.md).

## Build from source

Requires Bun 1.4.4.

```bash
bun install
bun run typecheck
bun run build:single-exe
```

Development deploys go through `scripts/deploy-dev.sh`; working rules for
agents are in [CLAUDE.md](CLAUDE.md) and [AGENTS.md](AGENTS.md).

## License and credits

AGPL-3.0, like upstream: see [LICENSE](LICENSE). If you run a modified
version for others over a network, you must offer them its source.

HAPI is by [tiann](https://github.com/tiann/hapi) and contributors; the name
means "哈皮", a Chinese transliteration of [Happy](https://github.com/slopus/happy).
All credit for the original work goes to them.
