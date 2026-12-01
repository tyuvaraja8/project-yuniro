#!/bin/bash
# PreToolUse (Edit|Write): block edits to files Claude must not touch.
# Exit 2 = block, stderr is fed back to Claude.
INPUT=$(cat)
FILE_PATH=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty')
FILE_PATH="${FILE_PATH//\\//}"

PROTECTED=(".env" "package-lock.json" "pnpm-lock.yaml" "yarn.lock" ".git/" "docs/source/")

for pattern in "${PROTECTED[@]}"; do
  case "$FILE_PATH" in
    *".env.example") continue ;;   # the template is editable
  esac
  if [[ "$FILE_PATH" == *"$pattern"* ]]; then
    echo "Blocked: $FILE_PATH matches protected pattern '$pattern'. Ask the user before changing it." >&2
    exit 2
  fi
done
exit 0
