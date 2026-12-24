#!/usr/bin/env bash
# Allows Write and Edit only in packages/<name>/test/integration/ or apps/<name>/test/integration/.
# Fixtures there are allowed too. Used by the tester agent (PreToolUse).
f=$(jq -r '.tool_input.file_path // empty')
[ -z "$f" ] && exit 0
f=$(realpath -m "$f")
# The root comes from the file, because the tester may write into a worktree of this repo.
dir=$(dirname "$f")
while [ ! -d "$dir" ]; do dir=$(dirname "$dir"); done
common() { git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null; }
if root=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) && [ "$(common "$dir")" = "$(common .)" ]; then
  [[ ${f#"$root"/} =~ ^(packages|apps)/[^/]+/test/integration/ ]] && exit 0
fi
echo "tester agent may write only in packages/<name>/test/integration/. Blocked: $f" >&2
exit 2
