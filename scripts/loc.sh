#!/bin/bash
# LOC ohne Tests, nur getrackte Quelltexte
cd "$1"
for d in cli hub web shared android ios relay website docs; do
  [ -d "$d" ] || { echo "$d 0"; continue; }
  n=$(git ls-files "$d" | grep -E '\.(ts|tsx|js|jsx|mjs|kt|kts|java|swift|css|sql|sh|gradle|xml)$' \
    | grep -vE '(\.test\.|\.spec\.|__tests__/|/test/|/tests/|/androidTest/|Tests/|/fixtures/|/corpus/|/e2e/)' \
    | xargs -r cat 2>/dev/null | wc -l)
  echo "$d $n"
done
