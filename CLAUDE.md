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
- Keep it simple. Do not add features that the SPEC does not ask for.

## Team flow

The user is the project lead. The main session coordinates and delegates to agents in
`.claude/agents/`. Agents prepare work. The user decides.

### Agents

- `architect`: drafts ADRs in `docs/adr/`. Exists.
- `spec-advisor`: gives options and a recommendation for one SPEC gap. Read-only. Exists.
- `requirements`: drafts GitHub issues from the SPEC and ADRs. Exists.
- `ux`: writes UX specs in `docs/ux/` for UI work. Exists.
- `developer`: implements one `ready` issue in one package, using TDD. Exists.
- `tester`: checks acceptance criteria and writes integration tests. Exists.

Do not delegate to an agent that does not exist. Tell the user instead.

### Feature flow

1. The user describes the feature.
2. The SPEC changes first. Nothing is built that the SPEC does not describe.
3. If the feature needs a new dependency, a `packages/shared` change or a technology
   choice, the architect drafts an ADR. The user accepts it.
4. For UI work, a UX spec comes before the issues.
5. The requirements agent drafts issues. The user approves the drafts. The issues
   are created with `needs-review`. The user sets `ready`.
6. The developer takes one `ready` issue and prepares a pull request.
7. The tester checks the acceptance criteria. A failure goes back to the developer.
8. The user runs `/code-review` on the pull request and reads the findings. The user
   decides which findings go back to the developer.
9. The user reviews and merges.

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
- Commit, push and merge.

## Ask before

- Add, remove or upgrade a dependency.
- Change `packages/shared` contracts without an ADR.
- Change the SPEC.
- Commit or push.
