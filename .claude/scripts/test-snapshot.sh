#!/usr/bin/env bash
# Self-check for snapshot.sh. Usage: .claude/scripts/test-snapshot.sh
set -eu
s=$(cd "$(dirname "$0")" && pwd)/snapshot.sh
d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
cd "$d"; git init -q -b main; git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
head=$(git rev-parse HEAD); echo a > new.ts
sha=$(bash "$s" "$head" refs/ship/issue-1/r0)
[ "$(git rev-parse refs/ship/issue-1/r0)" = "$sha" ] || { echo "FAIL ref"; exit 1; }
[ "$(git rev-parse HEAD)" = "$head" ] || { echo "FAIL HEAD moved"; exit 1; }
[ "$(git diff --name-only "$head..$sha")" = new.ts ] || { echo "FAIL new file missing"; exit 1; }
echo "snapshot self-check pass"
