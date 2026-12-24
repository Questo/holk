#!/usr/bin/env bash
# Runs each guard hook on sample input and checks the exit code. Usage: .claude/hooks/test-hooks.sh
set -u
h=$(cd "$(dirname "$0")" && pwd); root=$(git -C "$h" rev-parse --show-toplevel); cd "$root" || exit 1
fail=0; n=0
t() { local want=$1 hook=$2 json=$3; shift 3
  n=$((n+1))
  printf '%s' "$json" | "$h/$hook" "$@" >/dev/null 2>&1; local got=$?
  [ "$got" = "$want" ] || { echo "FAIL $hook $* want=$want got=$got: $json"; fail=1; }; }
fp() { jq -nc --arg f "$1" '{tool_input:{file_path:$f}}'; }
cmd() { jq -nc --arg c "$1" '{tool_input:{command:$c}}'; }

# tester-scope
t 0 tester-scope.sh "$(fp packages/daemon/test/integration/a.test.ts)"
t 0 tester-scope.sh "$(fp "$root/packages/os/test/integration/fixtures/s.jsonl")"
t 2 tester-scope.sh "$(fp packages/daemon/src/a.test.ts)"
t 2 tester-scope.sh "$(fp packages/daemon/src/a.ts)"
t 2 tester-scope.sh "$(fp packages/daemon/test/integration/../../src/a.ts)"
t 2 tester-scope.sh "$(fp /tmp/a.test.ts)"
t 0 tester-scope.sh '{"tool_input":{}}'
# adr-scope
t 0 adr-scope.sh "$(fp docs/adr/0009-x.md)"
t 2 adr-scope.sh "$(fp docs/SPEC.md)"
t 2 adr-scope.sh "$(fp docs/adr/../SPEC.md)"
t 2 adr-scope.sh "$(fp CLAUDE.md)"
# bash-guard write
for c in 'pnpm test 2>&1 | tail -n 50' 'git status --porcelain' 'git switch -c issue-1-x' \
  'git add -A && git diff --cached HEAD | git patch-id --stable' 'ls >/dev/null' 'gh issue view 3' \
  'node -e "[1].map(x => x)"'; do t 0 bash-guard.sh "$(cmd "$c")" write; done
for c in 'echo x > a.ts' 'cat <<EOF >> a.ts' 'sed -i s/a/b/ a.ts' 'git commit -m x' 'git push origin x' \
  'gh pr create --draft' 'gh api repos/o/r -X POST' "node -e \"require('fs').writeFileSync('a','b')\"" \
  'echo x | tee a.ts' 'git reset --hard'; do t 2 bash-guard.sh "$(cmd "$c")" write; done
# bash-guard readonly
for c in 'gh issue view 3' 'git log --oneline -5' 'rg foo > /tmp/x.txt' 'git diff main...HEAD'; do
  t 0 bash-guard.sh "$(cmd "$c")" readonly; done
for c in 'rm -rf docs' 'git add -A' 'pnpm add zod' 'mkdir x' 'echo x > docs/a.md'; do
  t 2 bash-guard.sh "$(cmd "$c")" readonly; done
# developer-scope, in a temp repo
d=$(mktemp -d); git -C "$d" init -q; git -C "$d" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
( cd "$d" || exit 1
  t 2 developer-scope.sh "$(fp packages/a/src/x.ts)"            # not on an issue branch
  git switch -qc issue-1-x
  t 0 developer-scope.sh "$(fp packages/a/src/x.ts)"
  t 2 developer-scope.sh "$(fp packages/a/test/integration/x.test.ts)"
  t 2 developer-scope.sh "$(fp docs/x.md)"; exit "$fail" ) || fail=1; n=$((n+4))
# tester-scope, on a worktree of the temp repo and on a different repo
( cd "$d" || exit 1
  git worktree add -q .claude/worktrees/w
  t 0 tester-scope.sh "$(fp "$d/.claude/worktrees/w/packages/a/test/integration/x.test.ts")"
  t 2 tester-scope.sh "$(fp "$d/.claude/worktrees/w/packages/a/src/x.ts")"
  t 2 tester-scope.sh "$(fp "$root/packages/os/test/integration/x.test.ts")"; exit "$fail" ) || fail=1; n=$((n+3))
rm -rf "$d"
[ "$fail" = 0 ] && echo "all hook tests pass ($n cases)"; exit "$fail"
