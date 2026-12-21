#!/usr/bin/env bash
# Blocks Write and Edit off an issue-* branch, outside packages/<name>/ and apps/<name>/,
# and in a second package once the working tree has changes in another one.
# Used by the developer agent (PreToolUse).
f=$(jq -r '.tool_input.file_path // empty')
[ -z "$f" ] && exit 0
root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
branch=$(git -C "$root" branch --show-current)
case "$branch" in
  issue-[0-9]*-*) ;;
  *)
    echo "developer agent edits only on an issue-<number>-* branch. Current: ${branch:-detached}. Blocked: $f" >&2
    exit 2
    ;;
esac
rel=$(realpath -m --relative-to="$root" "$f")
case "$rel" in
  packages/*/* | apps/*/*) ;;
  *)
    echo "developer agent may write only in packages/<name>/ or apps/<name>/. Blocked: $f" >&2
    exit 2
    ;;
esac
case "$rel" in
  */test/integration/*)
    echo "developer agent does not write integration tests. The tester owns test/integration/. Blocked: $f" >&2
    exit 2
    ;;
esac
pkg=$(echo "$rel" | cut -d/ -f1-2)
other=$(git -C "$root" status --porcelain --untracked-files=all |
  awk '{print $NF}' | grep -E '^(packages|apps)/[^/]+/' | cut -d/ -f1-2 | sort -u | grep -vxF "$pkg")
if [ -n "$other" ]; then
  echo "developer agent works in one package. Changes exist in: $other. Blocked: $f" >&2
  exit 2
fi
exit 0
