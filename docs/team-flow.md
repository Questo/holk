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
        ▼   repeat for each ready issue, in dependency order
 ┌─────────────────────────────────────────────────────────────┐
 │ STEP 5: BUILD                                               │
 │                                                             │
 │   main ──▶ [developer] #12                                  │
 │            branch issue-12-pr-age                           │
 │            TDD: red ─▶ green ─▶ refactor                    │
 │            pnpm build / test / lint                         │
 │            report + draft PR text                           │
 │            no commit, no push                               │
 │                                                             │
 │   Stops and asks if:  not ready │ blocker open │            │
 │   2nd package needed │ new dependency │ shared change       │
 └─────────────────────────────────────────────────────────────┘
        │
        ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ STEP 6: TEST                                                │
 │                                                             │
 │   main ──▶ [tester] #12                                     │
 │            switches to PR branch                            │
 │            runs each criterion, writes integration tests    │
 │            flags "Out of scope" work                        │
 │                                                             │
 │        verdict                                              │
 │       ┌───┴────────────┐                                    │
 │     FAIL             PASS                                   │
 │       │                │                                    │
 │       ▼                │                                    │
 │   back to [developer]  │                                    │
 │   with gap list        │                                    │
 └────────────────────────┼────────────────────────────────────┘
                          ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ STEP 7: REVIEW (user only)                                  │
 │                                                             │
 │   User runs /code-review on the PR                          │
 │   User picks findings ──▶ [developer] fixes ──▶ [tester]    │
 └─────────────────────────────────────────────────────────────┘
                          │
                          ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ STEP 8: SHIP (user only)                                    │
 │   User commits ─▶ pushes ─▶ reviews ─▶ merges               │
 │   Then: next ready issue (#13, then #14)                    │
 └─────────────────────────────────────────────────────────────┘


 WHO CAN WRITE WHAT
 ------------------------------------------------------------
 architect     docs/adr/ only
 ux            docs/ux/ only          (hook: ux-scope.sh)
 requirements  GitHub issues only     (no repo files)
 developer     one package: code + unit tests
 tester        *.test.ts integration tests only (hook: tester-scope.sh)
 user          SPEC, accepts ADR/UX, sets ready, commit, push, merge
```
