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
                                      │  tag v*-kev.N → release.yml → GitHub Release (binary, sha256, APKs)
scripts/deploy-dev.sh ─► /opt/hapi/dev/releases/<v>-<hash>/{hapi,build-info.json}
                           │  (build-info: version, gitHash, dirty, tag, sha256)
sudo hapi-promote <v> ────┴─► /opt/hapi/prod/releases/<v>/ ─► current ─► hapi-prod-hub + hapi-prod-runner
```

## Files in this directory

- `systemd/user/hapi-dev-{hub,runner}.service`: dev user units. `deploy-dev.sh` installs them into `~/.config/systemd/user/`.
- `systemd/hapi-prod-{hub,runner}.service`: prod system units. `install-prod.sh` installs them.
- `hapi-promote`: the promote, rollback and list tool. It runs as root from `/usr/local/sbin`.
- `install-prod.sh`: one-time, idempotent root setup. Supports `--check` and `--dry-run`.
- `tests/hapi-promote-dryrun.sh`: a no-root test of `hapi-promote` against a throwaway tree.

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
3. Run `sudo hapi-promote v0.37.1-kev.N`. The first promote starts the hub without an account. Health only needs a running hub, not a login.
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

## Promote flow (`hapi-promote <release>`)

1. **Resolve the release.** Either name a dev release dir (`0.37.1-kev.1-<hash>`) or a tag (`v0.37.1-kev.1`). A tag resolves to the newest clean dev build carrying it.
2. **Refuse** if any of these hold:
   - `build-info.json` says `dirty`.
   - It has no `v*-kev.*` tag.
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

## Permissions

- The prod hub runs as `hapi`, sandboxed with `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp`, `PrivateDevices`, no capabilities, a syscall filter, and `ReadWritePaths=/var/lib/hapi/prod` only. `systemd-analyze security` rates it 1.3 (OK). It spawns no processes. Its only outbound traffic is HTTPS to Web-Push endpoints and, with `HAPI_ANDROID_PUSH=fcm`, to `oauth2.googleapis.com` and `fcm.googleapis.com`.
- `MemoryDenyWriteExecute` is off because Bun's JIT needs W+X memory.
- `hapi-promote` reads dev releases that kevin owns, so kevin controls their content. The sha256 check protects the copy's integrity, but it does not prove who made the release. Promote only builds you produced from a tag.

## Residual risks

- **The prod runner runs as `kevin`.** Claude Code sessions run in kevin's context, unsandboxed. They can read `/etc/hapi/prod-runner.env` (root:kevin 640), which contains the runner's `CLI_API_TOKEN`. That token lets a process register as a CLI or runner in the prod hub's `/cli` namespace. Since stage 5 it no longer grants web or app access. A malicious or confused session could still impersonate a machine or session on the prod hub. Mitigation: rotate `CLI_API_TOKEN` in both `prod.env` and `prod-runner.env` if you suspect a leak.
- Sessions have all of kevin's file permissions, including `~/hapi-secrets` and the dev data in `/var/lib/hapi/dev`. They cannot read `/var/lib/hapi/prod`, which is owned by hapi with mode 700.
- Backups contain the full prod DB and are root-only (600).
