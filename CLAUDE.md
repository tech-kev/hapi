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
  do not change it. The old test install (`hapi-hub`/`hapi-runner`, `~/.hapi`)
  was removed on 2026-12-04, Happy on 2026-12-08.

## Jira workflow (bugs and features)

The epic for this fork is **SOF-14**. The general Jira workflow (statuses,
assumptions, short comments, screenshots) lives in `~/.claude/CLAUDE.md`.
hapi-specific differences:

- "Fertig" means: normal gate passed (commit rules above) and deployed to
  **dev**. Then set "Bereit zum Testen" with a short comment.
- "Done" only once it runs in **prod**, i.e. Kevin promoted a release that
  contains it. Agents never promote.

## Secrets

- Never print, log or commit: `CLI_API_TOKEN`, passwords, keystore + password,
  Firebase service-account JSON, `google-services.json`, dev credentials.
- Load env files only inside scripts (`set -a; . /etc/hapi/dev.env; set +a`),
  never `cat`/`echo` them. Secret material lives in `~/hapi-secrets/` (600).
- GitHub secrets are set via `gh secret set NAME < file`, never via argv.

## Git

- Push only to `origin` (tech-kev/hapi): branch `main`, tags `v<major>.<minor>.<patch>` (optional `-rcN`), `stage-N`.
  Push tags one by one, never `git push --tags`: the clone also holds upstream's
  `v0.x` tags, and pushing them would start upstream's release workflow in this repo.
- No force-push, nothing to `upstream`, no issues/PRs at tiann/hapi.
- One commit per finished task. No `Co-Authored-By` lines (neither Claude nor HAPI) and no hapi.run links.
- Global rules for all sessions on this VM (guard hook, ports, no sudo, process hygiene) live in `~/.claude/CLAUDE.md`.

## Database

Never edit or delete existing migrations; new ones are additive only. Data and
tables of removed features stay. Old sessions with removed agent flavors must
still render read-only (not resumable).

## Tests and gate

Run test suites **one after another, never in parallel**: the VM's RAM is
shared with all sessions. (The CLI suite writes its hub config to a unique
`/tmp/hapi-test-config-<random>.json` per run since SOF-135, so runs from
different sessions or worktrees no longer overwrite each other's config.)
Gate at the end of each stage:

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

Android builds: prefer the GitHub workflow `android`. Local Gradle builds only
one at a time, never in parallel across worktrees, subagents or sessions: each
build starts its own Gradle + Kotlin daemon (several GB), which caused OOM kills
on 2026-12-06. Run `./gradlew --stop` after a local build. Heap limits come from
`~/.gradle/gradle.properties` (overrides `android/gradle.properties`).

Fix rule: max. 3 repair attempts per red check, then `git revert` the task and
record it under "Offen" in docs/FORK.md.
