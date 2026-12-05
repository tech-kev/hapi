# CLAUDE.md — HAPI fork (tech-kev/hapi)

@AGENTS.md

## Purpose

Lean, self-hosted HAPI for **Claude Code only**. Fork of `tiann/hapi` (AGPL-3.0).
Removed (see docs/FORK.md): other agents, iOS, relay/tunnel, passkeys, website,
extra notification channels, fleet features (peers, groups, boards, voice, …).
Kept: Claude sessions, scratchlist, session jobs, fork/branch/rewind/export,
file + git view, web terminal, Web-Push, direct FCM, own Android app.

**Server layout and the release/update flow live in `ops/README.md`** (sections
"Host layout" and "Release and update flow").
**Working state, checklist and decisions live in `docs/FORK.md`.** After a context
reset or in a new session: read this file and `docs/FORK.md` first, then continue
with the next open item.

## Prod / Dev rules

- **Port 3006 is prod: never touch it** (no curl, no restart, no config edits).
- Never modify `/opt/hapi/prod`, `/var/lib/hapi/prod`, `/etc/hapi/prod*.env`,
  `/etc/hapi/fcm-prod.json`, `/var/backups/hapi`.
- Dev (port 3007, `/opt/hapi/dev`, `/var/lib/hapi/dev`, `/etc/hapi/dev.env`) is
  deployed **only** via `scripts/deploy-dev.sh [deploy|build|restart|status|logs]`.
- Prod updates happen **exclusively by Kevin** via `sudo hapi-promote <release>`
  (see `ops/README.md`). Agents never use sudo.
- Claude Code versions: dev via `scripts/claude-version.sh dev <v>`; prod only by
  Kevin via `scripts/claude-version.sh promote <v>` (see `ops/README.md`).
- `/usr/local/bin/hapi` is the prod CLI symlink (managed by `ops/install-prod.sh`);
  do not change it. Do not touch Happy (`~/.happy`). The old test install
  (`hapi-hub`/`hapi-runner`, `~/.hapi`) was removed on 2026-12-04.

## Jira workflow (bugs and features)

Bugs and features for this fork are tracked in Jira (Atlassian MCP), project
"Softwareideen" (key `SOF`), under **SOF-14**. This applies to hapi only, not to
other projects on this VM.

1. Items under SOF-14 in status **"Starte Entwicklung"** are ready for review:
   read them, then tell Kevin how you would implement each one. Do not start yet.
2. Only after Kevin's explicit go for an item: set it to **"In Entwicklung"**,
   then implement it (normal gate, commit rules above).
3. When the work is finished and deployed to dev: set it to **"Bereit zum Testen"**.
4. When it runs in prod (Kevin promoted a release that contains it; agents
   never promote): set it to **"Done"**.
5. Items in **"Fehlerhaft"** came back from Kevin's test: his latest comment
   says what is broken or still to do. Rework them (status "In Entwicklung"),
   then set them to "Bereit zum Testen" again.

Never change the status of items without Kevin's go, and never transition
items outside SOF-14.

**Screenshots are essential**, always look at them before proposing anything.
Images in descriptions only appear as `blob:` URLs (not fetchable). Instead:
`getJiraIssue` with `fields: ["attachment"]` → attachment ids →
`executeRead` `downloadJiraIssueAttachment` → run the returned short-lived
`curl` into `/tmp/jira-sof/` → view the file with the Read tool.

## Secrets

- Never print, log or commit: `CLI_API_TOKEN`, passwords, keystore + password,
  Firebase service-account JSON, `google-services.json`, dev credentials.
- Load env files only inside scripts (`set -a; . /etc/hapi/dev.env; set +a`),
  never `cat`/`echo` them. Secret material lives in `~/hapi-secrets/` (600).
- GitHub secrets are set via `gh secret set NAME < file`, never via argv.

## Git

- Push only to `origin` (tech-kev/hapi): branch `main`, tags `v*-kev.*`, `stage-N`.
- No force-push, nothing to `upstream`, no issues/PRs at tiann/hapi.
- One commit per finished task. No `Co-Authored-By` lines (neither Claude nor HAPI) and no hapi.run links.
- Global rules for all sessions on this VM (guard hook, ports, no sudo, process hygiene) live in `~/.claude/CLAUDE.md`.

## Database

Never edit or delete existing migrations; new ones are additive only. Data and
tables of removed features stay. Old sessions with removed agent flavors must
still render read-only (not resumable).

## Tests and gate

Run test suites **one after another, never in parallel** (they share
`/tmp/hapi-test-config.json`). Gate at the end of each stage:

1. `bun run typecheck` green
2. `bun run test:<pkg>` for each package: no new failures vs. baseline in docs/FORK.md
3. Binary builds (`scripts/deploy-dev.sh build`)
4. `scripts/deploy-dev.sh` works and `http://127.0.0.1:3007/health` answers
5. E2E against dev via hub API: `bun scripts/e2e/dev-e2e.ts` (YOLO session,
   resume memory, `/clear`, fork)
6. If `android/` changed: GitHub workflow `android` green on the pushed commit

Test sessions on dev (E2E and ad-hoc checks) go under `~/projekte-dev/e2e/`:
the E2E script keeps that folder muted on the dev hub, so they send no
notifications (SOF-54). Only a test that needs notifications runs under
`~/projekte-dev/e2e-notify/` (`dev-e2e.ts --notify`). Delete test sessions
afterwards.

Fix rule: max. 3 repair attempts per red check, then `git revert` the task and
record it under "Offen" in docs/FORK.md.
