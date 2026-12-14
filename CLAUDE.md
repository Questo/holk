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
- `packages/hosts`: provider implementations (Azure DevOps).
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
- Keep it simple. Do not add features that the SPEC does not ask for.

## Ask before

- Add, remove or upgrade a dependency.
- Change `packages/shared` contracts without an ADR.
- Change the SPEC.
- Commit or push.
