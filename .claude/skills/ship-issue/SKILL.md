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
   label `ready`, a blocker is open, or a criterion is unclear.
2. Run the `developer` agent on the issue. It creates the issue branch.
3. Run the `tester` agent on the branch. Its verdict is `PASS`, `PASS+NOTES` or `FAIL`,
   with a patch-id.
4. Run `/code-review` on the branch diff against `main`.
5. If the tester verdict is `FAIL`, or a review finding is above low (nit), send the
   developer only the listed findings. It fixes them on the same branch. Then go back
   to step 3. One fix is one round.
6. After 3 rounds, stop. Report to the user what still fails. Do not weaken a test or a
   check to pass.
7. On `PASS` or `PASS+NOTES` and a clean review:
   - Run `git add` for the changes, including the tester's integration tests.
   - Commit in the repo commit style. Push the issue branch. Never push `main`.
   - Run `gh pr create --draft`. Fill `.github/pull_request_template.md`. Put the tester
     report in Evidence. List each review finding and what was done.
8. Compute the patch-id of the commit: `git diff origin/main...HEAD | git patch-id --stable`
   (first field). It must equal the tester's patch-id. If it differs, go back to step 3.
9. Post `gh pr comment` with exactly `holk-verdict: PASS patch-id <id> review: clean`.
   Then run `gh pr ready`.

## Rules

- After a rebase or a new commit, run steps 3 and 4 again. Post a new verdict comment.
- Never merge, approve or close a PR.
- The user confirms the commit and push prompts.
- Parallel issues: run one session per issue with `claude --worktree issue-<n>`. Run
  `pnpm install` first.
