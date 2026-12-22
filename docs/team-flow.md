# Team flow: example scenario

Scenario: "Show stale pull requests on the dashboard."
Source: `CLAUDE.md` and `.claude/agents/`. The SPEC is the source of truth.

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
 │   │   /code-review <level> on B..snapshot (explicit target) │
 │   │        │                                                │
 │   │   FAIL, Important or blocking nit (REVIEW.md)?         │
 │   └── yes: only those findings go to [developer]            │
 │       (not pre-existing ones: PR follow-ups; not SPEC gaps: │
 │       parked, "needs SPEC decision", the user decides)      │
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
 ux            docs/ux/ only          (hook: ux-scope.sh)
 requirements  GitHub issues only     (no repo files)
 developer     one package: code + unit tests   (hooks: developer-scope.sh, bash-guard write)
 tester        test/integration/ only           (hooks: tester-scope.sh, bash-guard write)
 user          SPEC, accepts ADR/UX, sets ready, merge, commit/push prompts
```
