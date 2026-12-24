---
name: ship-issue
description: Runs developer, tester, design-reviewer (web only) and /code-review on one ready issue, fixes findings, and opens a draft pull request.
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
   From round 1, add this text after the target: the findings of all prior rounds, each with
   its severity, and "A finding on code that did not change since it was first reported keeps
   its first severity, unless you show a new concrete failure scenario."
   If `git diff --name-only $B refs/ship/issue-$ARGUMENTS/r0 -- packages/web` lists a file,
   also run the `design-reviewer` agent on the same range. Pass the issue number and, from
   round 1, its prior report. Use the ref of the current round.
5. These items block: a tester `FAIL`, a design-reviewer finding, an Important finding, or a nit in a blocking class:
   - security, or a `REVIEW.md` violation;
   - a break of a CLAUDE.md "Rules" line;
   - denial of service from untrusted input (nested or user-built regex, unbounded or
     quadratic work);
   - path or symlink traversal, shell or command injection.

   A finding that `/code-review` or the design-reviewer marks pre-existing never blocks. List it in the PR body as a
   follow-up. If it is Important or in a blocking class above, also report it to the user
   before you commit.

   Before each fix round, check each blocking item. If the fix needs behavior that
   `docs/SPEC.md` does not define, do not send it to the developer. This includes a choice
   between fix designs with different behavior. Mark it `needs SPEC decision` and report it.
   The user can run `spec-advisor` or make a follow-up issue. Send the other blocking items
   to the developer. A parked item still blocks the PR, unless the user says that it can go
   to a follow-up issue. If only parked items block, stop.
   Park each design-reviewer `needs design decision` in the same way. The user decides it and
   changes `docs/ux/design-system.md` or the UX spec.

   If any item blocks, send the developer only the fix brief below. It fixes the findings
   on the same branch. One fix is one round. For round k, snapshot again
   (`Sk=$(.claude/scripts/snapshot.sh $S(k-1) refs/ship/issue-$ARGUMENTS/rk)`), then go
   back to step 3. Review `$B..refs/ship/issue-$ARGUMENTS/rk` in step 4. Every round is a
   full review.

   Fix brief. Send exactly this and nothing more. Copy each finding text, `file:line` and
   rule. Do not add a fix design, an approach or code.

   ```
   Fix round <k> for issue #<n> on branch <branch>. Do not re-read the SPEC or ADRs unless a finding names them.
   Findings to fix (each needs a red test first, except a design finding in CSS or markup):
   1. [<source: tester|review|design>] <file>:<line> - <finding text> - <criterion, REVIEW.md or design rule>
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
     report, and the design-reviewer report if it ran, in Evidence. List each blocking finding and what was done. List follow-ups.
     Mark each follow-up that stops the verdict comment (step 9). List the other nits under
     "Review nits not fixed".
   - Delete the snapshot refs: `git update-ref -d refs/ship/issue-$ARGUMENTS/rN` for each.
8. Compute the patch-id of the commit: `git diff $B HEAD | git patch-id --stable`
   (first field). It must equal the tester's patch-id. If it differs, go back to step 3.
9. Post `gh pr comment` with exactly `holk-verdict: PASS patch-id <id> review: clean`.
   Then run `gh pr ready`.
   Do not post this comment if the user deferred a `needs SPEC decision` or
   `needs design decision` item, or if a
   pre-existing finding is Important or in a blocking class (step 5). The PR stays manual-merge.
10. Append one line per round and agent to `~/.claude/routing-log.md`, then one summary line:
    `date | holk #<n> R<k> dev|test|design|review | <agent>/<model>@<effort> (frontmatter|param) | <tokens> | <retries> | <result> | no`
    The tester line includes the mode: `holk #<n> R<k> test light | tester/sonnet@medium (frontmatter) | <tokens> | 0 | PASS, 3 carried | no`.
    The developer line for a fix round says `dev brief`: `holk #<n> R<k> dev brief | ...`.
    The review line notes each parked finding: `... | 1 needs SPEC decision | no`.
    Take tokens from the agent usage report only. Never bundle rounds.

## Rules

- Never run `/code-review` without a level and a target.
- After a rebase or a new commit, run steps 3 and 4 again. Post a new verdict comment.
- Never merge, approve or close a PR.
- Do not edit CLAUDE.md, agent files, skills or settings during a run. It breaks the prompt
  cache for later spawns.
- The user confirms the commit and push prompts.
- Parallel issues: run one session per issue with `claude --worktree issue-<n>`. Run
  `pnpm install` first.
