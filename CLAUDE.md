# Holk

Local dashboard for consultants: AI session usage and pull request activity, with
desktop notifications. Read `docs/SPEC.md` before you change anything. The SPEC is
the source of truth.

## Commands

- `pnpm install`
- `pnpm build` (runs `tsc -b`)
- `pnpm test` (Vitest)
- `pnpm lint` (Biome check)

Run build, test and lint after every change. Report failures as they are.

## Layout

- `packages/shared`: event types and the provider interface.
- `packages/daemon`: store, config, AI usage, notification rules, web server.
- `packages/providers`: provider implementations (Azure DevOps).
- `packages/os`: notifications, keyring, paths, autostart, tray.
- `packages/hook`: Claude Code hook entry. Imports only `@holk/shared`.
- `packages/web`: dashboard UI.
- `apps/holk`: CLI. The only published package.

## Rules

- Packages depend on `@holk/shared`. Do not import another package's internals.
- Platform-specific code lives only in `packages/os`.
- The hook must start fast and fail silently. Never block a Claude Code session.
- Tokens go in the OS keyring only. Never in config, database or logs.
- The web server listens on `127.0.0.1` only. Check `Host` and `Origin`.
- Session log parsing must skip entries it cannot parse.
- Read `docs/ux/design-system.md` before UI work. Use only its colors, for their roles.
- Keep it simple. Do not add features that the SPEC does not ask for.

## Team flow

The user is the project lead. The main session coordinates and delegates to agents in
`.claude/agents/`. Agents prepare work. The user decides.

The main session reads `docs/team-flow.md` before flow work.

### Model tests

- A `*.model.test.ts` file names the files it covers and the commit it was synced to.
- If you change a covered file, run the model test again and update the synced commit.

### Issues

- Template: `.github/ISSUE_TEMPLATE/task.md`.
- One issue, one package, one pull request.
- Only `ready` issues go to the developer.
- An issue links the SPEC and ADRs. It does not copy them.

### Decisions only the user makes

- Accept an ADR.
- Create an issue, and set `ready`.
- Change the SPEC. An agent edits it only when the user asks.
- Add a dependency.
- Merge a `tier:high` pull request, and confirm the commit and push prompts in `/ship-issue`.
- Turn auto-merge on or off.

## Ask before

- Add, remove or upgrade a dependency.
- Change `packages/shared` contracts without an ADR.
- Change the SPEC.
- Commit or push outside `/ship-issue`.
- Continue after 3 failed fix rounds. Stop and report.
