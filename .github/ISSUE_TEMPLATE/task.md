---
name: Task
about: A small, self-contained task for one developer agent
labels: ["needs-review"]
---

## Goal

<One or two sentences. What changes, and why.>

## Package

<One of: shared, daemon, providers, os, hook, web, apps/holk.
If you need more than one, split the issue.>

## Size

Estimated changed lines: <total> (source <n> + tests <n>. Split the issue if source is above 150.)
Risk paths: <none | paths from `.github/risk-paths.txt` (tier:high)>

## Read first

- `docs/SPEC.md` sections: <numbers>
- ADRs: <links, or "none">
- Other files: <paths>

## Blocked by

<Issue or ADR numbers, or "none". Do not start while a blocker is open.>

## Acceptance criteria

- [ ] <Observable result 1>
- [ ] <Observable result 2>
- [ ] <Edge case: empty, unparsable or missing input, or the error path, with the expected result.>
- [ ] Tests cover the criteria above.

## Out of scope

- <Things the developer must not do.>

## Verify

- [ ] `pnpm build`
- [ ] `pnpm test`
- [ ] `pnpm lint`

TDD: <yes | no (reason). Default is yes.>

## Notes

<Risks, unverified facts, open questions. Optional.>
