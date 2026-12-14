#!/usr/bin/env bash
# Blocks Write and Edit on anything except *.test.ts. Used by the tester agent (PreToolUse).
f=$(jq -r '.tool_input.file_path // empty')
[ -z "$f" ] && exit 0
case "$f" in
  *.test.ts) exit 0 ;;
esac
echo "tester agent may write only *.test.ts files. Blocked: $f" >&2
exit 2
