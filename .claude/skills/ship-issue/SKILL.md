---
name: ship-issue
description: Runs developer, tester and /code-review on one ready issue, fixes findings, and opens a draft pull request.
disable-model-invocation: true
argument-hint: <issue number>
---

# Ship issue

Run the chain for issue `$ARGUMENTS`. The user reviews and merges the PR. The Tier workflow can auto-merge a `tier:low` PR.

## Steps

1. Read the issue with `gh issue view $ARGUMENTS`. Stop and report if it lacks the
   label `ready`, a blocker is open, or a criterion is unclear. Run `git fetch origin`.
2. Run the `developer` agent on the issue. Do not pass a `model` parameter. It creates
   the issue branch. Then set `B=$(git merge-base origin/main HEAD)`. Use this one base
   for every diff and patch-id below.
3. Run the `tester` agent on the branch. Pass `B`. Its verdict is `PASS`, `PASS+NOTES`
   or `FAIL`, with a patch-id.
4. Snapshot all work, new files included, and review it with an explicit target:
   `S0=$(.claude/scripts/snapshot.sh HEAD refs/ship/issue-$ARGUMENTS/r0)`, then
   `/code-review high --include-nits $B..refs/ship/issue-$ARGUMENTS/r0`.
   Always type the level (`high`). Never run `/code-review` with no target.
5. These items block: a tester `FAIL`, an Important finding, or a nit in a blocking class:
   - security, or a `REVIEW.md` violation;
   - a break of a CLAUDE.md "Rules" line;
   - denial of service from untrusted input (nested or user-built regex, unbounded or
     quadratic work);
   - path or symlink traversal, shell or command injection.

   If any item blocks, send the developer only the fix brief below. It fixes the findings
   on the same branch. One fix is one round. For round k, snapshot again
   (`Sk=$(.claude/scripts/snapshot.sh $S(k-1) refs/ship/issue-$ARGUMENTS/rk)`), then go
   back to step 3. Review `$B..refs/ship/issue-$ARGUMENTS/rk` in step 4. Every round is a
   full review.

   Fix brief. Send exactly this and nothing more:

   ```
   Fix round <k> for issue #<n> on branch <branch>. Do not re-read the SPEC or ADRs unless a finding names them.
   Findings to fix (each needs a red test first):
   1. [<source: tester|review>] <file>:<line> - <finding text> - <criterion or REVIEW.md rule>
   Do not change other files, except a test file next to a named file. Report with the same headings as before. List each finding as fixed or not fixed, with the test name.
   ```

   Re-test mode. Pass the tester `mode: full` or `mode: light`, the prior tester report,
   and the files changed since the prior round (`git diff --name-only $S(k-1) $Sk`).
   Round 0 is full. A fix round is full if the prior tester verdict was `FAIL`, or if
   `.claude/ship-full` exists. Otherwise it is light. This applies to all tiers.
   If `.claude/ship-full` exists, run every round in full mode (full re-test, developer
   gets the prior full context as before).
6. After 3 rounds, stop. Report to the user what still fails. Do not weaken a test or a
   check to pass.
7. On `PASS` or `PASS+NOTES` and no blocking item:
   - Run `git add` for the changes, including the tester's integration tests.
   - Commit in the repo commit style. Push the issue branch. Never push `main`.
   - Run `gh pr create --draft`. Fill `.github/pull_request_template.md`. Put the tester
     report in Evidence. List each blocking finding and what was done. List the other
     nits under "Review nits not fixed".
   - Delete the snapshot refs: `git update-ref -d refs/ship/issue-$ARGUMENTS/rN` for each.
8. Compute the patch-id of the commit: `git diff $B HEAD | git patch-id --stable`
   (first field). It must equal the tester's patch-id. If it differs, go back to step 3.
9. Post `gh pr comment` with exactly `holk-verdict: PASS patch-id <id> review: clean`.
   Then run `gh pr ready`.
10. Append one line per round and agent to `~/.claude/routing-log.md`, then one summary line:
    `date | holk #<n> R<k> dev|test|review | <agent>/<model>@<effort> (frontmatter|param) | <tokens> | <retries> | <result> | no`
    The tester line includes the mode: `holk #<n> R<k> test light | tester/sonnet@medium (frontmatter) | <tokens> | 0 | PASS, 3 carried | no`.
    The developer line for a fix round says `dev brief`: `holk #<n> R<k> dev brief | ...`.
    Take tokens from the agent usage report only. Never bundle rounds.

## Rules

- Never run `/code-review` without a level and a target.
- After a rebase or a new commit, run steps 3 and 4 again. Post a new verdict comment.
- Never merge, approve or close a PR.
- The user confirms the commit and push prompts.
- Parallel issues: run one session per issue with `claude --worktree issue-<n>`. Run
  `pnpm install` first.
