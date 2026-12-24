# Architecture Decision Records

An ADR records one decision and the reason for it. The SPEC (`../SPEC.md`) says what
the system is now. ADRs say why. If they conflict, the accepted ADR wins. Then fix
the SPEC in the same change.

## Index

Add one line here for each new ADR.

- [0001](0001-sqlite-driver.md): SQLite driver for the daemon store is `node:sqlite`; Node `>=24.15.0`.
- [0002](0002-event-types.md): `@holk/shared` holds the event types and one `const` array of kinds.
- [0003](0003-node-type-definitions.md): Node type definitions come from `@types/node` in the root.
- [0004](0004-bundle-holk-package.md): `rolldown` bundles the workspace into the `holk` package.
- [0005](0005-system-tray.md) (accepted): the tray uses built-in OS facilities, no tray package.
- [0006](0006-keyring.md) (accepted): the keyring uses our own D-Bus client, Linux only.
- [0007](0007-provider-contract.md) (accepted): a provider has `check` and `poll`; built-in `fetch`.
- [0008](0008-web-ui.md) (accepted): the web UI is plain TypeScript, no framework, served from memory with a CSP.
- [0009](0009-desktop-notifications.md) (accepted): notifications use our own D-Bus client, Linux only.

## When an ADR is required

- A change to `packages/shared` contracts.
- A new dependency, or a new package.
- A change to a SPEC rule on architecture or security.
- A technology choice, for example the SQLite driver, web framework, bundler or tray
  library.

An ADR is not required for bug fixes or refactors inside one package.

## Files

- Path: `docs/adr/NNNN-short-title.md`. Number in order: `0001`, `0002`.
- Keep each ADR under one page.
- Do not edit an accepted ADR. Write a new ADR that supersedes it. Set the old status
  to `superseded by NNNN`.

## Statuses

- `proposed`: drafted, waiting for review.
- `accepted`: approved. Only the project owner sets this status. Agents never do.
- `rejected`: reviewed and declined. Keep the file.
- `superseded by NNNN`: replaced by a later ADR.

## Flow

1. The developer finds a need and tells the lead.
2. The architect drafts an ADR with status `proposed`.
3. The project owner reviews it and sets `accepted` or `rejected`.
4. If the SPEC is affected, update the SPEC in the same change.
5. The developer implements. The commit or PR links the ADR.

## Template

```markdown
# NNNN. Title

Status: proposed

## Context

What problem or need forces a decision? State the facts and constraints.

## Decision

What do we do? Use active voice.

## Consequences

What gets easier? What gets harder? What risks remain?
```
