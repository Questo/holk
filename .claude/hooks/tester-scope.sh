#!/usr/bin/env bash
# Allows Write and Edit only in packages/<name>/test/integration/ or apps/<name>/test/integration/.
# Fixtures there are allowed too. Used by the tester agent (PreToolUse).
f=$(jq -r '.tool_input.file_path // empty')
[ -z "$f" ] && exit 0
root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
rel=$(realpath -m --relative-to="$root" "$f")
[[ $rel =~ ^(packages|apps)/[^/]+/test/integration/ ]] && exit 0
echo "tester agent may write only in packages/<name>/test/integration/. Blocked: $f" >&2
exit 2
