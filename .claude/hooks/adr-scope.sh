#!/usr/bin/env bash
# Allows Write and Edit only in docs/adr/. Used by the architect agent (PreToolUse).
f=$(jq -r '.tool_input.file_path // empty')
[ -z "$f" ] && exit 0
root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
case "$(realpath -m "$f")" in
  "$root"/docs/adr/*) exit 0 ;;
esac
echo "architect agent may write only in docs/adr/. Name the SPEC lines to change in the ADR instead. Blocked: $f" >&2
exit 2
