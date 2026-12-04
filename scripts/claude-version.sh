#!/usr/bin/env bash
# Manage the Claude Code version used by the HAPI runners. No sudo.
#
#   PROD (prod runner, interactive shells): the global npm install
#        ~/.npm-global/bin/claude (found via PATH).
#   DEV  (dev runner): HAPI_CLAUDE_PATH in ops/systemd/user/hapi-dev-runner.service
#        points at $CC_ROOT/dev/node_modules/.bin/claude; "dev" is a symlink
#        into $CC_ROOT/versions/<version>.
#
# Flow: install <v> → dev <v> → test on 3007 (new dev sessions, E2E) → Kevin runs
# promote <v> in an SSH shell. The runner resolves the binary per session spawn,
# so switching needs no runner restart; running sessions keep their binary.
#
# Usage: scripts/claude-version.sh [status|install <v>|dev <v>|promote <v>|prune]
set -euo pipefail

CC_ROOT="${HAPI_CC_ROOT:-$HOME/.local/share/claude-code}"
PKG="@anthropic-ai/claude-code"
KEEP_VERSIONS=3
export PATH="$HOME/.npm-global/bin:$PATH"

die() { echo "claude-version: $*" >&2; exit 1; }
log() { echo "claude-version: $*"; }

valid_version() {
    [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.]+)?$ ]] || die "invalid version '$1' (expected e.g. 2.1.283)"
}

bin_version() {
    "$1" --version 2>/dev/null | awk '{print $1; exit}'
}

prod_version() {
    bin_version "$HOME/.npm-global/bin/claude" || true
}

dev_version() {
    if [[ -L "$CC_ROOT/dev" ]]; then
        basename "$(readlink "$CC_ROOT/dev")"
    fi
}

installed_versions() {
    local d
    for d in "$CC_ROOT"/versions/*/; do
        [[ -d "$d" && "$d" != *.tmp/ ]] && basename "$d"
    done | sort -V
}

cmd_status() {
    echo "prod: $(prod_version || echo '?')  (~/.npm-global/bin/claude)"
    echo "dev:  $(dev_version || echo 'not set')  ($CC_ROOT/dev)"
    echo "installed:"
    installed_versions | sed 's/^/  /'
    echo "latest on npm: $(npm view "$PKG" version 2>/dev/null || echo '?')"
}

cmd_install() {
    local v="$1" dir
    valid_version "$v"
    dir="$CC_ROOT/versions/$v"
    if [[ -x "$dir/node_modules/.bin/claude" ]]; then
        log "$v already installed"
        return
    fi
    mkdir -p "$CC_ROOT/versions"
    log "installing $PKG@$v into $dir"
    rm -rf "$dir.tmp"
    npm install --prefix "$dir.tmp" --no-audit --no-fund --silent "$PKG@$v" >/dev/null
    [[ "$(bin_version "$dir.tmp/node_modules/.bin/claude")" == "$v" ]] \
        || die "installed binary does not report version $v"
    mv "$dir.tmp" "$dir"
    log "installed $v"
}

cmd_dev() {
    local v="$1"
    valid_version "$v"
    [[ -x "$CC_ROOT/versions/$v/node_modules/.bin/claude" ]] || cmd_install "$v"
    ln -sfn "versions/$v" "$CC_ROOT/dev.tmp"
    mv -T "$CC_ROOT/dev.tmp" "$CC_ROOT/dev"
    log "dev now uses $v; new dev sessions pick it up (no runner restart needed)"
}

cmd_promote() {
    local v="$1" answer
    valid_version "$v"
    [[ -t 0 ]] || die "promote is interactive (Kevin only); run it in an SSH shell"
    [[ "$(dev_version)" == "$v" ]] || echo "warning: dev currently uses $(dev_version || echo 'nothing'), not $v"
    echo "Switch PROD Claude Code from $(prod_version || echo '?') to $v?"
    echo "Running sessions keep their binary; new prod sessions and shells use $v."
    read -r -p "Type the version to confirm: " answer
    [[ "$answer" == "$v" ]] || die "aborted"
    npm install -g --no-audit --no-fund --silent "$PKG@$v" >/dev/null
    [[ "$(prod_version)" == "$v" ]] || die "prod binary does not report $v after install"
    log "prod now uses $v"
}

cmd_prune() {
    local keep dev v
    [[ -d "$CC_ROOT/versions" ]] || return 0
    dev="$(dev_version || true)"
    keep="$(installed_versions | tail -n "$KEEP_VERSIONS")"
    for v in $(installed_versions); do
        [[ "$v" == "$dev" ]] && continue
        grep -qxF "$v" <<<"$keep" && continue
        log "removing $v"
        rm -rf "${CC_ROOT:?}/versions/$v"
    done
}

case "${1:-status}" in
    status) cmd_status ;;
    install) [[ $# -eq 2 ]] || die "usage: install <version>"; cmd_install "$2" ;;
    dev) [[ $# -eq 2 ]] || die "usage: dev <version>"; cmd_dev "$2"; cmd_prune ;;
    promote) [[ $# -eq 2 ]] || die "usage: promote <version>"; cmd_promote "$2" ;;
    prune) cmd_prune ;;
    *) die "unknown command '$1' (status|install|dev|promote|prune)" ;;
esac
