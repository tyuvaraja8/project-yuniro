#!/bin/bash
# Stop hook: before Claude ends its turn, run `npm run check` if there are changes.
# Blocks (exit 2) with the failure output so Claude fixes it.
# Silent no-op when: no package.json / no "check" script yet, or the tree is clean.
INPUT=$(cat)

# Already continued once because of this hook: let Claude stop, avoid loops.
if [ "$(echo "$INPUT" | jq -r '.stop_hook_active // false')" = "true" ]; then
  exit 0
fi

cd "$CLAUDE_PROJECT_DIR" 2>/dev/null || exit 0
[ -f package.json ] || exit 0
grep -q '"check"' package.json || exit 0

if git rev-parse --git-dir >/dev/null 2>&1; then
  if git diff --quiet && git diff --cached --quiet && [ -z "$(git ls-files -o --exclude-standard)" ]; then
    exit 0
  fi
fi

OUT=$(npm run -s check 2>&1)
STATUS=$?
if [ $STATUS -ne 0 ]; then
  echo "npm run check failed. Fix these before finishing (do not weaken or delete tests):" >&2
  echo "$OUT" | tail -40 >&2
  exit 2
fi
exit 0
