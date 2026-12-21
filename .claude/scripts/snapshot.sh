#!/usr/bin/env bash
# Stages all work, writes a commit that holds the whole work tree (new files included),
# points a ref at it and prints the SHA. Moves no branch. Usage: snapshot.sh <parent-sha> <ref>
# Example ref: refs/ship/issue-12/r0. The ref keeps the commit reachable for /code-review.
set -euo pipefail
git add -A
sha=$(git commit-tree "$(git write-tree)" -p "$1" -m "ship-issue snapshot")
git update-ref "$2" "$sha"
echo "$sha"
