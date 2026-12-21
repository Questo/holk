## Summary

<One or two sentences. What changes, and why.>

Closes #<issue>

## Package

<One of: shared, daemon, providers, os, hook, web, apps/holk.>

## Acceptance criteria

- [ ] <Copy each criterion from the issue.>
- [ ] Tests cover the criteria above.

## Evidence

<Show proof, not claims. CI runs build, test and lint again.>

- Commands and output: <`pnpm build`, `pnpm test`, `pnpm lint`, with the last lines of output.>
- Criteria: <For each criterion: the test that was red before the change and green after.>
- Tester verdict: <PASS, PASS+NOTES or FAIL.>
- `/code-review`: <Each finding and what was done about it, or "no findings".>
- Manual checks still open: <Or "none".>

## Checklist

- [ ] Change matches `docs/SPEC.md`.
- [ ] No new dependency, and no `packages/shared` change without an ADR.
- [ ] No token in config, database or logs.

## Notes

<Risks, unverified facts, open questions. Optional.>
