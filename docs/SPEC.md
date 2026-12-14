# Holk: Specification

Status: draft v0.1. Layout of the dashboard is open and owned by UX (see `UX-BRIEF.md`).

## 1. Problem

A consultant works for several clients and projects at once. The work is spread over
several hosts (Azure DevOps, GitHub, Bitbucket). The consultant also runs many AI
sessions at the same time and jumps between them.

- Pull request and comment news is lost in email noise.
- There is no single place to see what needs attention.
- AI usage (tokens, cost, time) is not visible per client, project or ticket.
- It is hard to see which AI sessions are running, idle or waiting for input.

## 2. Goals

- One local tool that collects host activity and AI usage across all clients.
- Clickable desktop notifications, only for events aimed at the user.
- A live overview of all AI sessions.
- AI usage per client, project and ticket.
- A history of what happened in each project.

## 3. Non-goals (version 1)

- Multi-user or shared server. One install serves one user on one machine.
- GitHub and Bitbucket providers. The interface exists, only Azure DevOps is built.
- AI tools other than Claude Code.
- Pipeline and build results.
- Data pruning.
- Tested support for macOS and Windows. The code is written for them, tested on Linux.

## 4. Concepts

- **Client**: a customer. Holds host connections, a color, a default ticket regex.
- **Project**: belongs to one client. Holds paths. May override color and ticket regex.
- **Path**: a directory on disk, in one project. Has one host connection. The repo
  (organization, repository) pre-fills from the git remote.
- **Host connection**: a host account for a client (for example one Azure DevOps
  organization). Has its own token in the OS keyring.
- **Session**: one AI session, keyed by the Claude Code session ID.
- **Ticket**: an id parsed from a branch name by regex.

A client may have several connections. A project may have several paths, for example
two repositories.

## 5. Architecture

One TypeScript process on Node. The code is a pnpm workspace. It is published as
one npm package (`holk`).

- **Daemon**: runs in the background, started by a user-level autostart entry.
- **Collector (AI)**: Claude Code hooks send session events. The daemon reads the
  session logs for token counts.
- **Collector (host)**: timer-based polling through a provider interface.
- **Store**: SQLite. Append-only raw events. Totals are computed from events.
- **Web app**: local dashboard and settings UI, served by the daemon.
- **Notifier**: OS desktop notifications.
- **Tray** (optional): a small icon with a menu. It runs as a thin layer. If it fails
  or the desktop has no tray, the daemon keeps running.

OS-specific code (notifications, keyring, paths, autostart, tray) sits in small
separate modules.

### Workspace layout

- `packages/shared`: event types and the provider interface.
- `packages/daemon`: store, config, AI usage, notification rules, web server.
- `packages/hosts`: provider implementations. Only Azure DevOps in version 1.
- `packages/os`: notifications, keyring, paths, autostart, tray.
- `packages/hook`: the Claude Code hook entry. It has few imports, so it starts fast.
- `packages/web`: dashboard and settings UI.
- `apps/holk`: the CLI. This is the only published package.

Rules:

- Packages depend on `shared`. They do not import each other's internals.
- `hook` imports only `shared`. It must not import `daemon`, `os` or `web`.
- Only `os` holds platform-specific code.

### Tooling

- Package manager: pnpm. Node 24.15 or later. SQLite: built-in `node:sqlite` (ADR 0001).
- Tests: Vitest. Lint and format: Biome. One config for each, at the repo root.

## 6. Data model

Raw events are append-only. Stored totals do not exist. Rules (path to project, branch
to ticket) are applied when reading, so a rule change also fixes old data.

Event kinds:

- Session: started, stopped, waiting for input, message with token usage.
- Host: PR opened or updated, review requested, comment, reply, mention,
  approval or rejection, PR completed or abandoned.

Each event stores: time, kind, session ID or host item ID, path or repo, branch,
and a payload (token counts, URL, author, text excerpt).

Retention: keep all data in version 1.

## 7. AI usage tracking

- **Live state** comes from Claude Code hooks. Hooks must exit fast, use a short
  timeout, and fail silently. A broken hook must never slow or block a session.
- **Usage** (tokens in, out, cache) comes from the session logs.
- **Project mapping**: the session working directory is matched to project paths.
  The longest matching prefix wins. Git worktrees resolve to the main repository
  through git and map to the same project automatically.
- **Ticket mapping**: a regex on the branch name, per message, so a branch switch
  inside a session is counted right. The client holds the default regex. A project
  can override it.
- **Unassigned**: a session with no matching path goes to an "Unassigned" bucket.
  One action assigns it and saves a path rule.
- **Time spent**: active time. A gap longer than 5 minutes between events ends the
  active period. The gap is configurable.
- **Cost**: tokens times a local, editable price table per model. Label as estimate.
- **Rollups**: client, project, ticket.

## 8. Host tracking

A provider interface, host-neutral:

- list pull requests
- list comments
- list review requests

Only the Azure DevOps provider is built. Polling every 2 minutes by default, set per
project, with back-off on errors and rate limits.

## 9. Notifications

- Only events aimed at the user: review requested, comment on own PR, reply to own
  comment, mention.
- All other events appear in the dashboard only.
- A click opens the PR or comment URL in the default browser. Where the OS cannot
  report clicks, the notification opens the dashboard item.
- The tray menu can pause notifications for 1 hour.

## 10. Configuration

- One JSON file in the user config directory. The dashboard writes it. The user may
  edit it by hand. It holds no secrets.
- Tokens are in the OS keyring only.
- Add-client and add-project flows: pick a path, read the git remote, pre-fill host
  and repo, user confirms or edits.
- Colors: client color, project inherits unless overridden. Used for tags.
- Setting `mascot`: on or off (the owl). Default: on.

## 11. Security

- The web server listens on `127.0.0.1` only.
- Reject requests with a wrong `Host` or `Origin` header. This blocks web pages in
  the browser from reading local data.
- Tokens never go in the config file or the database.
- The installer shows the change to the Claude Code settings and asks before it
  writes the hooks.

## 12. Install

- `npm install -g holk`, then `holk install`.
- The build bundles all workspace packages into the `holk` package. Users install
  one package. The workspace is a development structure only.
- `holk install` registers a user-level autostart (systemd user unit on Linux,
  launchd on macOS, Task Scheduler on Windows). No admin rights.
- Command name: `holk`.

## 13. Build order

1. Skeleton: daemon, SQLite, config file, web server with Host and Origin checks.
2. AI usage: hooks, log reader, project and ticket mapping, cost, active time.
3. Session overview (live state).
4. Azure DevOps provider, polling, event store.
5. Notifier and click-to-open.
6. Dashboard UI from the UX design.
7. Tray and mascot.
8. Installer and autostart.

Steps 2 and 3 come first because they are local and need no tokens.

## 14. Facts

Verified on the developer machine (Fedora, Sway on Wayland, Node 24, 2026-12-14):

- Claude Code session logs (`~/.claude/projects/*/*.jsonl`) hold, on each assistant
  entry: `message.usage` (`input_tokens`, `output_tokens`,
  `cache_creation_input_tokens`, `cache_read_input_tokens`), `gitBranch`, `cwd`,
  `sessionId`, `timestamp` and `message.model`. Checked on one recent session file
  (40 assistant entries, all with `gitBranch`).
- The notification server is `mako`. It reports the `actions` capability, so click
  handling through D-Bus is possible.
- A StatusNotifierWatcher is on the session bus, so tray icons work on this desktop.

Not verified:

- An end-to-end notification click (the capability exists, no click was tested).
- Click support on macOS and Windows.
- Tray support on other desktops. GNOME needs the AppIndicator extension.
- The log format on other machines or other Claude Code versions. Treat it as an
  unstable, unofficial format. The reader must skip entries it cannot parse.
- Bundling the workspace into one npm package. Native modules (keyring and tray)
  may not bundle cleanly.
- Package name `holk` is free on npm. No trademark or domain check was done.

## 15. Open items

- Dashboard layout and mascot placement: UX.
- Whether the mascot sprites may be shared with other users.
