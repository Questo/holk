# Team flow

The main session reads this before flow work. `CLAUDE.md` holds the rules for all agents.

## Agents

- `architect`: drafts ADRs in `docs/adr/`. Exists.
- `spec-advisor`: gives options and a recommendation for one SPEC gap. Read-only. Exists.
- `requirements`: drafts GitHub issues from the SPEC and ADRs. Exists.
- `ux`: writes UX specs in `docs/ux/` for UI work. Exists.
- `developer`: implements one `ready` issue in one package, using TDD. Exists.
- `tester`: checks acceptance criteria and writes integration tests. Exists.
- `design-reviewer`: checks UI changes and UX specs against `docs/ux/design-system.md`.
  Read-only. Exists.

Do not delegate to an agent that does not exist. Tell the user instead.

## Feature flow

1. The user describes the feature.
2. The SPEC changes first. Nothing is built that the SPEC does not describe.
3. If the feature needs a new dependency, a `packages/shared` change or a technology
   choice, the architect drafts an ADR. The user accepts it.
4. For UI work, a UX spec comes before the issues. The `design-reviewer` checks the draft
   before the user accepts it.
5. The requirements agent drafts issues. The user approves the drafts. The issues
   are created with `needs-review`. The user sets `ready`.
6. If a draft issue or a developer stop says "needs SPEC decision", the `spec-advisor`
   gives options and a recommendation. The user decides and changes the SPEC.
7. The user runs `/ship-issue <n>` for one `ready` issue. It runs the developer, the
   tester, the `design-reviewer` (only if `packages/web` changed) and `/code-review`.
   Failures, design findings, findings above low and blocking nits (`REVIEW.md`)
   go back to the developer, at most 3 fix rounds. Then it opens a draft pull request.
   A pre-existing finding never blocks; it becomes a follow-up in the PR body. A SPEC gap
   is parked as "needs SPEC decision" (step 6), a design gap as "needs design decision". If the user defers a parked gap, or a
   pre-existing finding that is Important or in a blocking class, no verdict is posted,
   so the pull request does not auto-merge.
8. The user reviews and merges. Exception: the Tier workflow auto-merges a `tier:low`
   pull request when CI passes and the verdict patch-id matches the diff. The user
   reviews it after the merge. Kill switch: `gh variable set AUTO_MERGE --body off`.

For parallel issues, run one session per issue with `claude --worktree issue-<n>`. Run
`pnpm install` first.

## After a merge

- The main session checks the linked issue with `gh issue view <n>`. If it is open, tell the user.

## Example scenario

Scenario: "Show stale pull requests on the dashboard."
Source: this file and `.claude/agents/`. The SPEC is the source of truth.

```
 USER (project lead)                MAIN SESSION (coordinator)
 -------------------                --------------------------
 "I want a stale-PR list"  ───────▶ reads CLAUDE.md + SPEC
                                            │
 STEP 1: SPEC FIRST                         ▼
 User approves SPEC edit  ◀──────── "SPEC has no stale-PR section.
 (agents never edit it)              Please change the SPEC."
        │
        ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ STEP 2: ADR (only if new dependency / shared change / tech) │
 │                                                             │
 │   main ──▶ [architect] ──▶ docs/adr/0007-stale-rule.md      │
 │            (opus)           status: proposed                │
 │                                   │                         │
 │   User reads ADR ◀────────────────┘                         │
 │   User sets: accepted                                       │
 └─────────────────────────────────────────────────────────────┘
        │
        ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ STEP 3: UX SPEC (UI work only)                              │
 │                                                             │
 │   main ──▶ [ux] ──▶ docs/ux/stale-prs.md  (status: draft)   │
 │            writes only in docs/ux/                          │
 │                                                             │
 │   main ──▶ [design-reviewer] checks the draft               │
 │   User asks changes ──▶ [ux] revises ──▶ User: accepted     │
 └─────────────────────────────────────────────────────────────┘
        │
        ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ STEP 4: ISSUES                                              │
 │                                                             │
 │   main ──▶ [requirements]                                   │
 │            checks gh issue list (no duplicates)             │
 │            drafts issues, one package each:                 │
 │              #12 providers: fetch PR age                    │
 │              #13 daemon : stale rule         (blocked: #12) │
 │              #14 web    : stale list         (blocked: #13) │
 │                                                             │
 │   User approves drafts ──▶ issues created: needs-review     │
 │   User sets label: ready   (one issue at a time)            │
 └─────────────────────────────────────────────────────────────┘
        │
        ▼   only if a draft issue or a developer stop says
        │   "needs SPEC decision" (also for a /ship-issue finding)
 ┌─────────────────────────────────────────────────────────────┐
 │ STEP 4b: SPEC DECISION (optional)                           │
 │                                                             │
 │   main ──▶ [spec-advisor]                                   │
 │   options + recommendation ──▶ user decides, edits SPEC     │
 └─────────────────────────────────────────────────────────────┘
        │
        ▼   repeat for each ready issue, in dependency order
 ┌─────────────────────────────────────────────────────────────┐
 │ STEP 5: SHIP ISSUE (user runs /ship-issue 12)               │
 │                                                             │
 │   main reads the issue. Stops if not ready / blocked.       │
 │                                                             │
 │   ┌─▶ [developer] #12                                       │
 │   │   branch issue-12-pr-age (fix rounds: same branch)      │
 │   │   TDD: red ─▶ green ─▶ refactor                         │
 │   │   pnpm build / test / lint                              │
 │   │   stops and asks if: not ready │ blocker open │         │
 │   │   2nd package │ new dependency │ shared change          │
 │   │        │                                                │
 │   │        ▼                                                │
 │   │   [tester] #12: runs each criterion, writes             │
 │   │   integration tests, flags "Out of scope" work          │
 │   │   verdict: PASS │ PASS+NOTES │ FAIL  + patch-id         │
 │   │        │                                                │
 │   │        ▼                                                │
 │   │   [design-reviewer] on B..snapshot (packages/web only)  │
 │   │        │                                                │
 │   │        ▼                                                │
 │   │   /code-review <level> on B..snapshot (explicit target) │
 │   │        │                                                │
 │   │   FAIL, design finding, Important or blocking nit?      │
 │   └── yes: only those findings go to [developer]            │
 │       (not pre-existing ones: PR follow-ups; not SPEC gaps: │
 │       parked, "needs SPEC decision", the user decides;      │
 │       design gaps: parked, "needs design decision")         │
 │       (max 3 rounds, then stop and report to the user)      │
 │       Fix round: short fix brief to [developer]; light      │
 │       re-test unless the last verdict was FAIL; full review │
 │                                                             │
 │   no: main adds, commits, pushes the issue branch           │
 │       (user confirms the commit and push prompts)           │
 │       opens a draft PR with Evidence + review findings      │
 │       comments "holk-verdict: PASS patch-id <id>            │
 │       review: clean", then marks the PR ready               │
 │   New commit or rebase: tester and review run again.        │
 └─────────────────────────────────────────────────────────────┘
        │
        ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ STEP 6: MERGE (user only)                                   │
 │   User reviews the PR ─▶ merges                             │
 │   Then: next ready issue (#13, then #14)                    │
 │   Parallel issues: one session each, with                   │
 │   claude --worktree issue-<n> (run pnpm install first)      │
 └─────────────────────────────────────────────────────────────┘


 WHO CAN WRITE WHAT
 ------------------------------------------------------------
 architect     docs/adr/ only                   (hooks: adr-scope.sh, bash-guard readonly)
 spec-advisor  nothing                          (hook: bash-guard readonly)
 design-reviewer nothing                        (hook: bash-guard readonly)
 ux            docs/ux/ only          (hook: ux-scope.sh)
 requirements  GitHub issues only     (no repo files)
 developer     one package: code + unit tests   (hooks: developer-scope.sh, bash-guard write)
 tester        test/integration/ only           (hooks: tester-scope.sh, bash-guard write)
 user          SPEC, accepts ADR/UX, sets ready, merge, commit/push prompts
```
