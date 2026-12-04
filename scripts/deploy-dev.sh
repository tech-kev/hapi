#!/usr/bin/env bash
# Build and deploy the HAPI fork to the local DEV instance (port 3007).
# No sudo. Never touches prod (/opt/hapi/prod, /var/lib/hapi/prod, port 3006).
#
# Usage: scripts/deploy-dev.sh [deploy|build|restart|status|logs]
#   deploy   (default) build, install release, switch symlink, restart, health check
#   build    build binary + build-info.json into cli/dist-exe only
#   restart  restart hapi-dev-hub and hapi-dev-runner, health check
#   status   show units, current release and health
#   logs     follow the journal of both dev units
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEV_ROOT="${HAPI_DEV_ROOT:-/opt/hapi/dev}"
ENV_FILE="${HAPI_DEV_ENV_FILE:-/etc/hapi/dev.env}"
HEALTH_URL="${HAPI_DEV_HEALTH_URL:-http://127.0.0.1:3007/health}"
KEEP_RELEASES=5
UNITS=(hapi-dev-hub.service hapi-dev-runner.service)
UNIT_SRC="$REPO_ROOT/ops/systemd/user"
UNIT_DST="$HOME/.config/systemd/user"

export PATH="$HOME/.bun/bin:$HOME/.npm-global/bin:$HOME/.local/bin:$PATH"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

die() { echo "deploy-dev: $*" >&2; exit 1; }
log() { echo "deploy-dev: $*"; }

guard_not_prod() {
    # Never operate against the prod port. The dev units read their config from
    # the env file only; a HAPI_API_URL inherited from a prod session (the runner
    # sets it to :3006) is dropped so nothing below can pick it up.
    if [[ "${HAPI_API_URL:-}" == *:3006* ]]; then
        log "ignoring inherited HAPI_API_URL (prod session); dev config comes from $ENV_FILE"
        unset HAPI_API_URL
    fi
    [[ -r "$ENV_FILE" ]] || die "cannot read $ENV_FILE"
    if grep -Eq '^[[:space:]]*(export[[:space:]]+)?HAPI_API_URL=.*:3006' "$ENV_FILE" \
        || grep -Eq '^[[:space:]]*(export[[:space:]]+)?HAPI_LISTEN_PORT=["'\'']?3006' "$ENV_FILE"; then
        die "$ENV_FILE points to port 3006 (prod). Aborting."
    fi
    [[ "$HEALTH_URL" != *:3006* ]] || die "health URL points to port 3006 (prod). Aborting."
    [[ "$DEV_ROOT" != /opt/hapi/prod* ]] || die "DEV_ROOT points to prod. Aborting."
}

build() {
    cd "$REPO_ROOT"
    log "installing dependencies"
    bun install --frozen-lockfile >/dev/null
    log "building web"
    bun run build:web >/dev/null
    (cd hub && bun run generate:embedded-web-assets >/dev/null)
    log "building binary"
    rm -rf cli/dist-exe
    (cd cli && bun run scripts/build-executable.ts --with-web-assets --outdir dist-exe)
    BUILD_DIR="$REPO_ROOT/$(dirname "$(find cli/dist-exe -mindepth 2 -maxdepth 2 -name build-info.json | head -n1)")"
    [[ -x "$BUILD_DIR/hapi" ]] || die "binary missing in $BUILD_DIR"
    log "built $(info_field version) $(info_field gitHash) dirty=$(info_field dirty) tag=$(info_field tag)"
}

# info_field <key> [file]  → value from build-info.json
info_field() {
    F="${2:-$BUILD_DIR/build-info.json}" K="$1" bun -e 'console.log(String(require(process.env.F)[process.env.K] ?? ""))'
}

install_units() {
    mkdir -p "$UNIT_DST"
    local changed=0
    for unit in "${UNITS[@]}"; do
        if ! cmp -s "$UNIT_SRC/$unit" "$UNIT_DST/$unit"; then
            install -m 644 "$UNIT_SRC/$unit" "$UNIT_DST/$unit"
            changed=1
        fi
    done
    if [[ $changed -eq 1 ]]; then
        systemctl --user daemon-reload
    fi
    systemctl --user enable "${UNITS[@]}" >/dev/null 2>&1 || true
}

health() {
    local tries="${1:-30}"
    for ((i = 1; i <= tries; i++)); do
        if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null 2>&1; then
            log "health OK ($HEALTH_URL)"
            return 0
        fi
        sleep 1
    done
    log "health FAILED ($HEALTH_URL)"
    return 1
}

restart() {
    guard_not_prod
    install_units
    mkdir -p "$HOME/projekte-dev"
    systemctl --user restart hapi-dev-hub.service
    health "${HAPI_DEV_HEALTH_TIMEOUT:-300}"
    systemctl --user restart hapi-dev-runner.service
    sleep 2
    systemctl --user is-active --quiet hapi-dev-runner.service || die "hapi-dev-runner is not active"
    log "runner active"
}

prune_releases() {
    local current
    current="$(readlink -f "$DEV_ROOT/current" || true)"
    mapfile -t releases < <(find "$DEV_ROOT/releases" -mindepth 1 -maxdepth 1 -type d ! -name '*.tmp' -printf '%T@ %p\n' | sort -rn | cut -d' ' -f2-)
    local kept=0
    for rel in "${releases[@]}"; do
        if [[ "$rel" == "$current" ]] || [[ $kept -lt $KEEP_RELEASES ]]; then
            kept=$((kept + 1))
            continue
        fi
        log "pruning old release $(basename "$rel")"
        rm -rf -- "$rel"
    done
}

deploy() {
    guard_not_prod
    build
    local version hash dirty name target
    version="$(info_field version)"
    hash="$(info_field gitHash)"
    dirty="$(info_field dirty)"
    name="${version}-${hash}"
    [[ "$dirty" == "true" ]] && name="${name}-dirty-$(date +%Y%m%d%H%M%S)"
    target="$DEV_ROOT/releases/$name"
    rm -rf -- "$target.tmp"
    mkdir -p "$target.tmp"
    install -m 755 "$BUILD_DIR/hapi" "$target.tmp/hapi"
    install -m 644 "$BUILD_DIR/build-info.json" "$target.tmp/build-info.json"
    (cd "$target.tmp" && echo "$(info_field sha256 "$target.tmp/build-info.json")  hapi" | sha256sum -c --quiet -) \
        || die "sha256 mismatch after copy"
    rm -rf -- "$target"
    mv "$target.tmp" "$target"
    # Atomic symlink switch.
    ln -sfn "releases/$name" "$DEV_ROOT/current.new"
    mv -T "$DEV_ROOT/current.new" "$DEV_ROOT/current"
    log "current -> releases/$name"
    restart
    prune_releases
    "$DEV_ROOT/current/hapi" --version
}

status() {
    systemctl --user --no-pager status "${UNITS[@]}" | sed -n '1,30p' || true
    echo "current: $(readlink "$DEV_ROOT/current" 2>/dev/null || echo '-')"
    [[ -f "$DEV_ROOT/current/build-info.json" ]] && cat "$DEV_ROOT/current/build-info.json"
    health 1 || true
}

cmd="${1:-deploy}"
case "$cmd" in
    deploy) deploy ;;
    build) guard_not_prod; build ;;
    restart) restart ;;
    status) status ;;
    logs) journalctl --user -f -u hapi-dev-hub.service -u hapi-dev-runner.service ;;
    *) die "unknown command '$cmd' (deploy|build|restart|status|logs)" ;;
esac
