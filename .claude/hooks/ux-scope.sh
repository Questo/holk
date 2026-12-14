#!/usr/bin/env bash
# Blocks Write and Edit outside docs/ux/. Used by the ux agent (PreToolUse).
f=$(jq -r '.tool_input.file_path // empty')
[ -z "$f" ] && exit 0
root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
case "$(realpath -m "$f")" in
  "$root"/docs/ux/*) exit 0 ;;
esac
echo "ux agent may write only in docs/ux/. Blocked: $f" >&2
exit 2
