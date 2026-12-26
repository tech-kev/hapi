# HAPI fork: operations (prod and dev)

This fork runs two instances on one host. Both are built from this repository:

| | DEV | PROD |
|---|---|---|
| Port | 3007 | 3006 |
| Binaries | `/opt/hapi/dev/releases/<version>-<hash>/` (kevin) | `/opt/hapi/prod/releases/<release>/` (root:root 755) |
| Active release | `/opt/hapi/dev/current` (symlink) | `/opt/hapi/prod/current` (symlink), `previous` for rollback |
| Data (`HAPI_HOME`) | `/var/lib/hapi/dev` (kevin, 700) | `/var/lib/hapi/prod` (hapi, 700) |
| Hub config | `/etc/hapi/dev.env` | `/etc/hapi/prod.env` (root:hapi 640) |
| FCM service account | `/etc/hapi/fcm-dev.json` | `/etc/hapi/fcm-prod.json` (root:hapi 640) |
| Hub service | user unit `hapi-dev-hub` | system unit `hapi-prod-hub` (`User=hapi`, sandboxed) |
| Runner service | user unit `hapi-dev-runner`, workspace `~/projekte-dev` | system unit `hapi-prod-runner` (`User=kevin`), workspace `~/projekte` |
| Runner config | `/etc/hapi/dev.env` | `/etc/hapi/prod-runner.env` (root:kevin 640) |
| Deployed by | `scripts/deploy-dev.sh` (no sudo) | `sudo hapi-promote <release>`, run by Kevin only |
| Backups | none | `/var/backups/hapi/<timestamp>-<old release>.tar.gz` (keeps 10) |

```
git push → CI (ci.yml, android.yml) ─┐
                                      │  tag v1.x.y   → release.yml → GitHub Release (binary, sha256, APKs)
scripts/deploy-dev.sh ─► /opt/hapi/dev/releases/<v>-<hash>/{hapi,build-info.json}
                           │  (build-info: version, gitHash, dirty, tag, sha256)
sudo hapi-promote <v> ────┴─► /opt/hapi/prod/releases/<v>/ ─► current ─► hapi-prod-hub + hapi-prod-runner
```

## Host layout

The VM is `192.168.0.221` (hostname `hapi-claude-code`). Both hubs bind to `0.0.0.0` (`HAPI_LISTEN_HOST` in the env files) and speak plain HTTP in the LAN. HTTPS for both comes from Kevin's Nginx Proxy Manager with Cloudflare in front.

```
                 Browser / phone (LAN)
                  │                 │
          :3006 (prod)        :3007 (dev)
                  │                 │
┌─ PROD (system units, root-managed) ───┐  ┌─ DEV (kevin's user units) ────────┐
│ hapi-prod-hub      runs as hapi       │  │ hapi-dev-hub      runs as kevin   │
│   data:   /var/lib/hapi/prod          │  │   data:   /var/lib/hapi/dev       │
│   config: /etc/hapi/prod.env          │  │   config: /etc/hapi/dev.env       │
│        ▲ Socket.IO (/cli)             │  │        ▲                          │
│ hapi-prod-runner   runs as kevin      │  │ hapi-dev-runner   runs as kevin   │
│   workspace: ~/projekte               │  │   workspace: ~/projekte-dev       │
│   state:  /var/lib/hapi/prod-runner   │  │   state:  /var/lib/hapi/dev       │
│   config: /etc/hapi/prod-runner.env   │  │                                   │
│   spawns Claude Code sessions         │  │   spawns Claude Code sessions     │
└───────────────────────────────────────┘  └───────────────────────────────────┘
  binary: /opt/hapi/prod/current            binary: /opt/hapi/dev/current
   → releases/<release>/ (root:root)         → releases/<version>-<hash>/ (kevin)
  changed only by sudo hapi-promote          changed by scripts/deploy-dev.sh
```

- **Source vs. running code.** `~/projekte/hapi` is the git working copy (`origin` = tech-kev/hapi, `upstream` = tiann/hapi). Neither instance runs from it: `deploy-dev.sh` copies a build into `/opt/hapi/dev/releases/`, and `hapi-promote` copies that into `/opt/hapi/prod/releases/`. Branch switches, `git pull` or a broken tree in the repo do not affect the running hubs.
- **Developing HAPI from HAPI.** `~/projekte` is the prod runner's workspace, so a prod session can work in `~/projekte/hapi`. `deploy-dev.sh` is safe from there. `hapi-promote` restarts the prod hub and runner and interrupts every prod session, including the one doing the work; run it from an SSH shell while no agent is busy. Sessions can be resumed afterwards.
- **`~/projekte-dev`** only holds scratch dirs for dev sessions (tests, E2E runs). It contains no code.
- **CLI.** `/usr/local/bin/hapi` is a symlink to `/opt/hapi/prod/current/hapi`.
- **Root boundary.** Promote and rollback need root (`/opt/hapi/prod`, `/var/lib/hapi/prod`, `/var/backups/hapi` and the system units are not kevin's). Without root only `hapi-promote --list` and `--dry-run` work. Agents never use sudo, so a session cannot change prod.
- **Removed:** the old upstream test install (user units `hapi-hub`/`hapi-runner`, `~/.hapi`, `~/.local/share/hapi`) was deleted on 2026-12-04. Happy (npm package `happy`, `~/.happy`) was removed on 2026-12-08.

## Release and update flow

1. Develop on `main`, push, wait for `ci` (and `android` if `android/` changed), deploy to dev with `scripts/deploy-dev.sh` and test on port 3007.
2. Release (agent): bump the version to `<version>` in `cli/package.json`, `bun.lock`, `shared/src/buildInfo.ts` and `android/app/build.gradle.kts`; commit as `release: <version>`; tag `v<version>`; push `main` and the tag. `release.yml` publishes the binary and both APKs.
3. Build the tagged tree on dev (`scripts/deploy-dev.sh` with HEAD on the tag, clean) so a promotable dev release exists, then check it with `ops/hapi-promote --dry-run v<version>`.
4. Promote (Kevin): `sudo hapi-promote v<version>`. Roll back with `sudo hapi-promote --rollback`.
   Versions follow plain semver since 1.0.0 (before: `0.37.1-kev.N`): patch for fixes, minor for new features, major for breaking changes (for example a data or setup step Kevin has to do by hand). `-rcN` marks a prerelease. The number is the fork's own and says nothing about the upstream version.
5. Android: Obtainium picks up `hapi-android.apk` from the GitHub release.

## Claude Code version

Claude Code is pinned (`DISABLE_AUTOUPDATER=1` in `~/.claude/settings.json`) and updated with `scripts/claude-version.sh` (no sudo):

| | Binary | Changed by |
|---|---|---|
| PROD runner, shells | `~/.npm-global/bin/claude` (global npm, via `PATH`) | `scripts/claude-version.sh promote <v>`, interactive, Kevin only |
| DEV runner | `HAPI_CLAUDE_PATH=~/.local/share/claude-code/dev/node_modules/.bin/claude` (set in the dev runner unit) | `scripts/claude-version.sh dev <v>` |

1. `scripts/claude-version.sh status` shows prod, dev, installed versions and the latest on npm.
2. `scripts/claude-version.sh dev <v>` installs `<v>` into `~/.local/share/claude-code/versions/<v>/` and points the `dev` symlink at it. The runner resolves the binary per session spawn, so no restart is needed; running sessions keep their binary. It keeps the 3 newest versions plus the dev one.
3. Test on 3007: start new dev sessions, run `bun scripts/e2e/dev-e2e.ts`.
4. Kevin, in an SSH shell: `scripts/claude-version.sh promote <v>` (type the version to confirm). It refuses without a TTY.

The global guard hook (`~/.claude/hooks/guard-bash.sh`) blocks `npm -g` installs of Claude Code and `claude update` from sessions.

`~/.claude/settings.json` also sets `"cleanupPeriodDays": 365` (SOF-133). Claude Code deletes transcripts under `~/.claude/projects/` after 30 days by default, and a session whose transcript is gone can no longer be resumed, even though the hub still shows all its messages. Upstream tracks a hub-side rebuild in tiann/hapi #2824 / PR #2850.

## Files in this directory

- `systemd/user/hapi-dev-{hub,runner}.service`: dev user units. `deploy-dev.sh` installs them into `~/.config/systemd/user/`.
- `systemd/hapi-prod-{hub,runner}.service`: prod system units. `install-prod.sh` installs them.
- `hapi-promote`: the promote, rollback and list tool. It runs as root from `/usr/local/sbin`.
- `install-prod.sh`: one-time, idempotent root setup. Supports `--check` and `--dry-run`.
- `tests/hapi-promote-dryrun.sh`: a no-root test of `hapi-promote` against a throwaway tree.
- `hapi-backup`, `install-backup.sh`, `systemd/hapi-backup.{service,timer}`, `systemd/mnt-hapibackup.mount`: daily off-VM backup to an SMB share (see "Backup to the NAS").
- `tests/hapi-backup.sh`: a no-root test of `hapi-backup` against a throwaway tree.

## Dev workflow (no sudo)

```bash
scripts/deploy-dev.sh            # build, install release, switch symlink, restart, health check
scripts/deploy-dev.sh status     # units, current build-info, health
scripts/deploy-dev.sh logs       # follow both journals
scripts/deploy-dev.sh restart    # restart without rebuilding
scripts/deploy-dev.sh build      # build only (cli/dist-exe/<target>/{hapi,build-info.json})
```

`deploy-dev.sh` keeps the 5 newest dev releases. It aborts if `HAPI_API_URL` points at port 3006. A build from a working tree with uncommitted changes is marked `dirty`, and its release dir gets a `-dirty-<timestamp>` suffix. Such a build can never be promoted.

## First-time prod setup (Kevin, as root)

1. Read `ops/install-prod.sh`, then run `sudo bash ops/install-prod.sh --check` and then `sudo bash ops/install-prod.sh`.
   - It installs `hapi-promote` and the units, and stops and disables the old test install's user services (`hapi-hub`, `hapi-runner`). `~/.hapi` stays.
   - It points `/usr/local/bin/hapi` at `/opt/hapi/prod/current/hapi`. The old file is kept as `hapi.testinstall-<date>`.
   - It enables the units but does **not** start them.
2. Build a clean, tagged dev release: check out the tag, then run `scripts/deploy-dev.sh`.
3. Run `sudo hapi-promote v<version>`. The first promote starts the hub without an account. Health only needs a running hub, not a login.
4. Create the admin account (the hub may keep running):
   ```bash
   sudo -u hapi bash -c 'set -a; . /etc/hapi/prod.env; exec /opt/hapi/prod/current/hapi setup'
   ```
5. Make the hub reachable from the LAN if needed. By default it binds to `127.0.0.1` only, so `http://<vm-ip>:3006` is refused. Add to `/etc/hapi/prod.env`, then run `sudo systemctl restart hapi-prod-hub.service`:
   ```
   HAPI_LISTEN_HOST=0.0.0.0
   HAPI_PUBLIC_URL=http://<vm-ip>:3006
   ```
   This is plain HTTP. Web Push, PWA install and the release Android app (HTTPS only) need HTTPS, for example through a reverse proxy. `prod.env` survives promotes; this step is one-time.
6. Behind Cloudflare and NPM, give the login rate limit the real client address; otherwise one attacker locks everyone out of new logins. Add to `prod.env` and restart the hub:
   ```
   HAPI_TRUST_PROXY=1
   HAPI_CLIENT_IP_HEADER=cf-connecting-ip
   ```

## Promote flow (`hapi-promote <release>`)

1. **Resolve the release.** Either name a dev release dir (`1.0.0-<hash>`) or a tag (`v1.0.0`). A tag resolves to the newest clean dev build carrying it.
2. **Refuse** if any of these hold:
   - `build-info.json` says `dirty`.
   - It has no `v<semver>` tag.
   - The binary's sha256 does not match `build-info.json`.
3. **Confirm.** You must type the release name.
4. **Copy** to `/opt/hapi/prod/releases/<release>/` (root:root, 755) and check the sha256 again on the copy.
5. **Stop** runner and hub, then save `/var/lib/hapi/prod` as `/var/backups/hapi/<timestamp>-<old release>.tar.gz` (mode 600).
6. **Switch** the `current` symlink atomically. `previous` then points to the old release.
7. **Start** the hub, run the health check against `http://127.0.0.1:3006/health` (up to 60 s), then start the runner.
8. **On failure:** stop the services, restore the data from the backup just taken, point `current` at the old release again and start it. The tool reports this loudly. On a first promote there is no old release, so the services stay stopped.
9. **Retention:** keep 3 prod releases (`current` and `previous` are always kept) and 10 backups.

`hapi-promote --rollback` switches back to `previous` and restores the newest backup that was taken when leaving that release, because that release understands that data schema. Data written since then is lost from the live DB but saved first as `<timestamp>-<current>-pre-rollback.tar.gz`.

`hapi-promote --list` shows the prod releases, all dev releases with a promotable or rejected verdict and the reason, and the backups. `--dry-run` works for promote and rollback without root. It prints every action and does not touch services, files or port 3006. All paths can be overridden through `HAPI_PROMOTE_*` variables; see the script header.

## Backup to the NAS (`hapi-backup`)

The promote backups above stay on this VM. `hapi-backup` additionally writes a daily archive to an SMB share on the NAS (SOF-23):

- **Contents:** the prod and dev data dirs (SQLite copied consistently with `.backup` while the hub runs; `tmp`, `logs`, `runtime`, `locks` skipped), `/etc/hapi` (env files, FCM service account), kevin's `~/hapi-secrets`, `~/.key`, `~/.claude` (settings, hooks, CLAUDE.md, memories; no transcripts or caches), `~/.claude.json`, `~/scripts`, `~/.local/share/TOOLS.md`.
- **Format:** `hapi-backup-<host>-<YYYYmmdd-HHMMSS>.tar.gz`, mode 600, written under a temporary name and renamed when complete. With `HAPI_BACKUP_AGE_RECIPIENT` in `/etc/hapi/backup.env` and `age` installed it is encrypted (`.tar.gz.age`). Without it the archive holds secrets in plain form, so the share must be private.
- **Schedule and retention:** `hapi-backup.timer` runs daily at 03:30 (catches up after downtime). The newest 14 archives are kept, plus the first archive of each of the last 12 months.
- **Setup (Kevin, as root, once):** `apt install cifs-utils`, then `bash ops/install-backup.sh //<nas>/<share>[/<dir>]`, enter `username=`/`password=` in `/etc/hapi/backup-smb.cred` (600), then `systemctl restart mnt-hapibackup.mount; systemctl start hapi-backup.timer`. A test run: `systemctl start hapi-backup.service; journalctl -u hapi-backup -n 20`. `hapi-backup --dry-run` shows what would be saved, `hapi-backup --list` the archives on the share.
- **Restore:** stop the services, extract the archive (`tar -xzf`), copy `data/prod` back to the prod data dir (owner `hapi`, mode 700) and `files/etc/hapi` to `/etc/hapi`; kevin's files are under `files/home/kevin/`.

## Permissions

- The prod hub runs as `hapi`, sandboxed with `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp`, `PrivateDevices`, no capabilities, a syscall filter, and `ReadWritePaths=/var/lib/hapi/prod` only. `systemd-analyze security` rates it 1.3 (OK). It spawns no processes. Its only outbound traffic is HTTPS to Web-Push endpoints and, with `HAPI_ANDROID_PUSH=fcm`, to `oauth2.googleapis.com` and `fcm.googleapis.com`.
- `MemoryDenyWriteExecute` is off because Bun's JIT needs W+X memory.
- `hapi-promote` reads dev releases that kevin owns, so kevin controls their content. The sha256 check protects the copy's integrity, but it does not prove who made the release. Promote only builds you produced from a tag.

## Residual risks

- **The prod runner runs as `kevin`.** Claude Code sessions run in kevin's context, unsandboxed. They can read `/etc/hapi/prod-runner.env` (root:kevin 640), which contains the runner's `CLI_API_TOKEN`. That token lets a process register as a CLI or runner in the prod hub's `/cli` namespace. Since stage 5 it no longer grants web or app access. A malicious or confused session could still impersonate a machine or session on the prod hub. Mitigation: rotate `CLI_API_TOKEN` in both `prod.env` and `prod-runner.env` if you suspect a leak.
- Sessions have all of kevin's file permissions, including `~/hapi-secrets` and the dev data in `/var/lib/hapi/dev`. They cannot read `/var/lib/hapi/prod`, which is owned by hapi with mode 700.
- Backups contain the full prod DB and are root-only (600).
