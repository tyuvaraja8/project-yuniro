#!/bin/bash
# PostToolUse (Edit|Write): format the edited file if prettier is installed.
# Silent no-op until the project has prettier, so it never slows session 1.
INPUT=$(cat)
FILE_PATH=$(echo "$INPUT" | jq -r '.tool_input.file_path // empty')
[ -z "$FILE_PATH" ] && exit 0
cd "$CLAUDE_PROJECT_DIR" 2>/dev/null || exit 0
[ -x node_modules/.bin/prettier ] || exit 0
case "$FILE_PATH" in
  *.ts|*.tsx|*.js|*.jsx|*.json|*.css|*.md|*.html) ;;
  *) exit 0 ;;
esac
# Never reformat fixtures: whitespace and offsets in test emails are the test.
case "$FILE_PATH" in
  *"/fixtures/"*) exit 0 ;;
  *"/knowledge/"*) exit 0 ;;   # Obsidian vault notes: never auto-format
esac
node_modules/.bin/prettier --write --ignore-unknown "$FILE_PATH" >/dev/null 2>&1
exit 0
