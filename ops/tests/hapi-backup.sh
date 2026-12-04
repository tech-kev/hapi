#!/usr/bin/env bash
# Test für ops/hapi-backup gegen einen Wegwerf-Verzeichnisbaum (ohne root).
set -euo pipefail
BACKUP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/hapi-backup"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

mkdir -p "$T/data/prod" "$T/etc" "$T/home/.claude/projects/p/memory" "$T/target"
sqlite3 "$T/data/prod/hapi.db" 'create table t(x); insert into t values (42);'
echo '{"systemPrompt":"x"}' >"$T/data/prod/settings.json"
mkdir -p "$T/data/prod/tmp" && echo junk >"$T/data/prod/tmp/junk"
echo 'TOKEN=secret' >"$T/etc/prod.env"
echo '{}' >"$T/home/.claude/settings.json"
echo 'memo' >"$T/home/.claude/projects/p/memory/note.md"
echo '{"type":"transcript"}' >"$T/home/.claude/projects/p/session.jsonl"

export HAPI_BACKUP_SKIP_ENV=1 HAPI_BACKUP_TARGET="$T/target" HAPI_BACKUP_REQUIRE_MOUNT=0 \
    HAPI_BACKUP_DATA_DIRS="$T/data/prod:$T/data/missing" \
    HAPI_BACKUP_PATHS="$T/etc:$T/home/.claude:$T/home/nothing" HAPI_BACKUP_KEEP_DAILY=2 HAPI_BACKUP_KEEP_MONTHLY=1

fail() { echo "FAIL: $*" >&2; exit 1; }

dry="$("$BACKUP" --dry-run)"
grep -q "skip missing data dir" <<<"$dry" || fail "dry run should report missing dirs"
[[ -z "$(ls -A "$T/target")" ]] || fail "dry run must not write"

"$BACKUP" >/dev/null
archive="$(ls "$T/target"/hapi-backup-*.tar.gz)"
[[ "$(stat -c %a "$archive")" == 600 ]] || fail "archive must be mode 600"
mkdir "$T/out" && tar -C "$T/out" -xzf "$archive"
[[ "$(sqlite3 "$T/out/data/prod/hapi.db" 'select x from t')" == 42 ]] || fail "database not restored"
[[ -f "$T/out/data/prod/settings.json" ]] || fail "settings.json missing"
[[ ! -e "$T/out/data/prod/tmp" ]] || fail "tmp must be excluded"
grep -q secret "$T/out/files$T/etc/prod.env" || fail "env file missing"
[[ -f "$T/out/files$T/home/.claude/projects/p/memory/note.md" ]] || fail "claude memory missing"
[[ ! -e "$T/out/files$T/home/.claude/projects/p/session.jsonl" ]] || fail "transcripts must be excluded"

# Aufräumen: alte Stände (andere Monate) bis auf Tages- und Monatsquote löschen.
host="$(hostname -s)"
for stamp in 20250101-010000 20250102-010000 20250201-010000; do
    touch "$T/target/hapi-backup-$host-$stamp.tar.gz"
done
"$BACKUP" >/dev/null
mapfile -t left < <(ls "$T/target" | sort)
[[ ${#left[@]} -eq 2 ]] || fail "expected 2 backups after pruning, got: ${left[*]}"
[[ "$("$BACKUP" --list | wc -l)" -eq 2 ]] || fail "--list should show the kept backups"

echo "hapi-backup tests: OK"
