#!/usr/bin/env bash
# One-time (idempotent) installation of the HAPI fork's PROD side. Run as root:
#
#   sudo bash ops/install-prod.sh --check     # read-only: show what is missing / would change
#   sudo bash ops/install-prod.sh --dry-run   # print every action without changing anything
#   sudo bash ops/install-prod.sh             # install
#
# What it does:
#   1. /usr/local/sbin/hapi-promote (root:root 755)
#   2. /etc/systemd/system/hapi-prod-hub.service + hapi-prod-runner.service
#   3. stops + disables kevin's old test-install user services (hapi-hub, hapi-runner);
#      ~/.hapi is NOT touched
#   4. replaces /usr/local/bin/hapi with a symlink to /opt/hapi/prod/current/hapi
#      (the old file is kept as /usr/local/bin/hapi.testinstall-<date>)
#   5. systemctl daemon-reload + enable (NO start — the first `hapi-promote` starts prod)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OPS="$REPO_ROOT/ops"
OLD_USER="${HAPI_OLD_USER:-kevin}"
PROD_UNITS=(hapi-prod-hub.service hapi-prod-runner.service)
OLD_UNITS=(hapi-hub.service hapi-runner.service)
CLI_LINK=/usr/local/bin/hapi
CLI_TARGET=/opt/hapi/prod/current/hapi
PROMOTE_DST=/usr/local/sbin/hapi-promote

MODE=install
case "${1:-}" in
    "") ;;
    --check) MODE=check ;;
    --dry-run) MODE=dry-run ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
esac

say() { printf 'install-prod: %s\n' "$*"; }
todo=0
pending() { printf 'install-prod: [todo] %s\n' "$*"; todo=$((todo + 1)); }
run() {
    if [[ "$MODE" != install ]]; then
        printf '[%s] %s\n' "$MODE" "$*"
        return 0
    fi
    "$@"
}

if [[ "$MODE" == install && $EUID -ne 0 ]]; then
    echo "install-prod: must run as root (sudo bash ops/install-prod.sh)" >&2
    exit 1
fi

# --- preconditions (prepared by Kevin beforehand) --------------------------
check_pre() {
    local ok=1 p
    id hapi >/dev/null 2>&1 || { say "missing system user 'hapi'"; ok=0; }
    for p in /opt/hapi/prod/releases /var/lib/hapi/prod /var/lib/hapi/prod-runner /etc/hapi/prod.env /etc/hapi/prod-runner.env; do
        [[ -e "$p" ]] || { say "missing $p"; ok=0; }
    done
    [[ -f "$OPS/hapi-promote" ]] || { say "missing $OPS/hapi-promote"; ok=0; }
    for u in "${PROD_UNITS[@]}"; do
        [[ -f "$OPS/systemd/$u" ]] || { say "missing $OPS/systemd/$u"; ok=0; }
    done
    [[ $ok -eq 1 ]] || { say "preconditions not met"; exit 1; }
    bash -n "$OPS/hapi-promote"
    if command -v systemd-analyze >/dev/null 2>&1; then
        # Only binary-missing errors are expected before the first promote.
        local out
        out="$(systemd-analyze verify "${PROD_UNITS[@]/#/$OPS/systemd/}" 2>&1 | grep -v 'is not executable' | grep 'hapi-prod' || true)"
        [[ -z "$out" ]] || { say "unit verification failed:"; echo "$out"; exit 1; }
    fi
    say "preconditions OK"
}

# --- 1 + 2: hapi-promote and units -----------------------------------------
install_file() { # install_file <src> <dst> <mode>
    local src="$1" dst="$2" mode="$3"
    if [[ -f "$dst" ]] && cmp -s "$src" "$dst" && [[ "$(stat -c '%a %U %G' "$dst")" == "$mode root root" ]]; then
        say "up to date: $dst"
        return 1
    fi
    if [[ "$MODE" == check ]]; then
        pending "install $dst"
        return 0
    fi
    run install -o root -g root -m "$mode" "$src" "$dst"
    return 0
}

install_files() {
    local changed=0 u
    install_file "$OPS/hapi-promote" "$PROMOTE_DST" 755 || true
    for u in "${PROD_UNITS[@]}"; do
        if install_file "$OPS/systemd/$u" "/etc/systemd/system/$u" 644; then
            changed=1
        fi
    done
    if [[ $changed -eq 1 && "$MODE" != check ]]; then
        run systemctl daemon-reload
    fi
}

# --- 3: old test-install user services -------------------------------------
old_user_systemctl() {
    systemctl --user -M "${OLD_USER}@" "$@"
}

disable_old_services() {
    local u state enabled
    for u in "${OLD_UNITS[@]}"; do
        state="$(old_user_systemctl is-active "$u" 2>/dev/null || true)"
        enabled="$(old_user_systemctl is-enabled "$u" 2>/dev/null || true)"
        if [[ -z "$state" ]]; then
            # Query failed (not root, or no user manager for OLD_USER).
            if [[ "$MODE" == install ]]; then
                say "cannot query ${OLD_USER}'s user service $u; trying to disable anyway"
                old_user_systemctl disable --now "$u" || say "could not disable $u (maybe not installed)"
            else
                pending "stop + disable ${OLD_USER}'s user service $u (state unknown: run as root to query)"
            fi
            continue
        fi
        if [[ "$state" != active && "$state" != activating && "$enabled" != enabled ]]; then
            say "old user service $u already stopped/disabled ($state/$enabled)"
            continue
        fi
        if [[ "$MODE" == check ]]; then
            pending "stop + disable ${OLD_USER}'s user service $u (now: $state/$enabled)"
            continue
        fi
        run old_user_systemctl disable --now "$u"
    done
    say "~${OLD_USER}/.hapi is left untouched"
}

# --- 4: /usr/local/bin/hapi -> prod -----------------------------------------
link_cli() {
    if [[ -L "$CLI_LINK" && "$(readlink "$CLI_LINK")" == "$CLI_TARGET" ]]; then
        say "up to date: $CLI_LINK -> $CLI_TARGET"
        return 0
    fi
    if [[ "$MODE" == check ]]; then
        pending "replace $CLI_LINK with symlink -> $CLI_TARGET"
        return 0
    fi
    if [[ -e "$CLI_LINK" || -L "$CLI_LINK" ]]; then
        local backup
        backup="$CLI_LINK.testinstall-$(date +%Y%m%d)"
        [[ -e "$backup" ]] && backup="$backup-$(date +%H%M%S)"
        run cp -a "$CLI_LINK" "$backup"
        say "saved old $CLI_LINK as $backup"
    fi
    run ln -sfn "$CLI_TARGET" "$CLI_LINK.new"
    run mv -T "$CLI_LINK.new" "$CLI_LINK"
}

# --- 5: enable, never start -------------------------------------------------
enable_units() {
    local u
    for u in "${PROD_UNITS[@]}"; do
        if [[ "$(systemctl is-enabled "$u" 2>/dev/null || true)" == enabled ]]; then
            say "already enabled: $u"
        elif [[ "$MODE" == check ]]; then
            pending "enable $u (not started — first hapi-promote starts it)"
        else
            run systemctl enable "$u"
        fi
    done
}

check_pre
install_files
disable_old_services
link_cli
enable_units

if [[ "$MODE" == check ]]; then
    if [[ $todo -eq 0 ]]; then
        say "check: nothing to do"
    else
        say "check: $todo pending action(s); run without --check to apply"
    fi
    exit 0
fi
say "done. Next: sudo hapi-promote <release>   (see ops/README.md)"
