#!/usr/bin/env bash
# Dry-run test for ops/hapi-promote against a throwaway directory tree (no root needed).
set -euo pipefail
PROMOTE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/hapi-promote"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/dev/releases" "$T/prod/releases" "$T/data/prod" "$T/backups"
export HAPI_PROMOTE_DEV_RELEASES="$T/dev/releases" HAPI_PROMOTE_PROD_ROOT="$T/prod" \
    HAPI_PROMOTE_DATA_DIR="$T/data/prod" HAPI_PROMOTE_BACKUP_DIR="$T/backups" \
    HAPI_PROMOTE_HEALTH_URL="http://127.0.0.1:9/health"

mk() { # mk <dir> <dirty> <tag-json> [badsha]
    local d="$T/dev/releases/$1" sha
    mkdir -p "$d"
    printf '#!/bin/sh\necho %s\n' "$1" >"$d/hapi"
    chmod 755 "$d/hapi"
    sha="$(sha256sum "$d/hapi" | cut -d' ' -f1)"
    [[ "${4:-}" == badsha ]] && sha="$(printf '0%.0s' {1..64})"
    printf '{"version":"1.2.3","gitHash":"abc","dirty":%s,"tag":%s,"sha256":"%s"}\n' "$2" "$3" "$sha" >"$d/build-info.json"
}
mk good false '"v1.2.3"'
mk dirty true '"v1.2.3"'
mk untagged false null
mk badsha false '"v1.2.4"' badsha
mk rc false '"v1.2.3-rc1"'
mk oldscheme false '"v0.37.1-kev.12"'
mk oddtag false '"stage-7"'

fail=0
expect() { # expect <0|1> <description> <args...>
    local want="$1" desc="$2" got=0
    shift 2
    bash "$PROMOTE" "$@" >"$T/out" 2>&1 || got=1
    if [[ "$got" == "$want" ]]; then echo "ok   $desc"; else echo "FAIL $desc"; cat "$T/out"; fail=1; fi
}
expect 0 "list" --list
expect 0 "dry-run promote by tag" --dry-run v1.2.3
grep -q 'releases/good' "$T/out" || { echo "FAIL tag did not resolve to clean build"; fail=1; }
expect 0 "dry-run promote by dir" --dry-run good
expect 0 "accept release candidate tag" --dry-run rc
expect 0 "accept old kev tag" --dry-run oldscheme
expect 1 "reject non-version tag" --dry-run oddtag
expect 1 "reject dirty" --dry-run dirty
expect 1 "reject untagged" --dry-run untagged
expect 1 "reject sha mismatch" --dry-run v1.2.4
expect 1 "reject path traversal" --dry-run ../good
expect 1 "require root without --dry-run" good
expect 1 "rollback without previous" --dry-run --rollback
mkdir -p "$T/prod/releases/r1" "$T/prod/releases/r2"
ln -s releases/r2 "$T/prod/current"
ln -s releases/r1 "$T/prod/previous"
touch "$T/backups/20260101-000000-r1.tar.gz"
expect 0 "dry-run rollback" --dry-run --rollback
[[ -z "$(find "$T/prod/releases" -mindepth 1 -maxdepth 1 -name 'good*')" ]] || { echo "FAIL dry-run modified prod"; fail=1; }
[[ "$(find "$T/backups" -type f | wc -l)" -eq 1 ]] || { echo "FAIL dry-run wrote backups"; fail=1; }
exit $fail
