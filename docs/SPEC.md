# Holk: Specification

Status: draft v0.1. Layout of the dashboard is open and owned by UX (see `UX-BRIEF.md`).

## 1. Problem

A consultant works for several clients and projects at once. The work is spread over
several providers (Azure DevOps, GitHub, Bitbucket). The consultant also runs many AI
sessions at the same time and jumps between them.

- Pull request and comment news is lost in email noise.
- There is no single place to see what needs attention.
- AI usage (tokens, cost, time) is not visible per client, project or ticket.
- It is hard to see which AI sessions are running, idle or waiting for input.

## 2. Goals

- One local tool that collects provider activity and AI usage across all clients.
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

- **Client**: a customer. Holds provider connections, a color, a default ticket regex.
- **Project**: belongs to one client. Holds paths. May override color and ticket regex.
- **Path**: a directory on disk, in one project. Has one provider connection. The repo
  (organization, repository) pre-fills from the git remote.
- **Provider connection**: a provider account for a client (for example one Azure DevOps
  organization). Has its own token in the OS keyring.
- **Session**: one AI session, keyed by the Claude Code session ID.
- **Ticket**: an id parsed from a branch name by regex.

A client may have several connections. A project may have several paths, for example
two repositories.

## 5. Architecture

One TypeScript process on Node. The code is a pnpm workspace. It is published as
one npm package (`holk`).

- **Daemon**: runs in the background, started by a user-level autostart entry.
  `holk start` runs it in the foreground. The autostart entry runs the same command.
  Only one instance runs: the daemon binds the port and exits with an error if the
  port is busy. `holk stop` sends a shutdown request to the daemon. `holk status`
  asks the daemon for its name and version.
  The daemon logs to stderr. The autostart entry decides where logs go. Logs never
  hold tokens.
- **Collector (AI)**: Claude Code hooks send session events. The daemon reads the
  session logs for token counts.
- **Collector (provider)**: timer-based polling through a provider interface.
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
- `packages/providers`: provider implementations. Only Azure DevOps in version 1.
- `packages/os`: notifications, keyring, paths, autostart, tray.
- `packages/hook`: the Claude Code hook entry. It has few imports, so it starts fast.
- `packages/web`: dashboard and settings UI.
- `apps/holk`: the CLI. This is the only published package.

Rules:

- Packages depend on `shared`. They do not import each other's internals.
- `hook` imports only `shared`. It must not import `daemon`, `os` or `web`.
- Only `os` holds platform-specific code.

### Web API

- JSON over HTTP. All endpoints are under `/api`. Bodies are JSON.
- An error uses the right HTTP status and the body `{"error":"<message>"}`.
- Step 1 endpoints: `GET /api/status` returns `{"name":"holk","version":"<version>"}`.
  `POST /api/shutdown` stops the daemon.
- `GET /` returns a built-in placeholder page that shows that Holk runs, and the
  version. The dashboard (step 6) replaces it.

### Tooling

- Package manager: pnpm. Node 24.15 or later. SQLite: built-in `node:sqlite` (ADR 0001).
- Web server: built-in `node:http` in version 1.
- Tests: Vitest. Lint and format: Biome. One config for each, at the repo root.

## 6. Data model

Raw events are append-only. Stored totals do not exist. Rules (path to project, branch
to ticket) are applied when reading, so a rule change also fixes old data.

Event kinds:

- Session: started, stopped, prompt submitted, turn finished (idle), waiting for
  input, message with token usage.
- Provider: PR opened or updated, review requested, comment, reply, mention,
  approval or rejection, PR completed or abandoned.

Events live in one table, `events`. Each row stores: `time` (UTC, milliseconds),
`kind`, `item_id` (session ID or provider item ID), `path` (sessions) or `repo` (provider),
`branch`, a JSON `payload` (token counts, URL, author, text excerpt), and a
`dedup_key`. The key is unique and may be `NULL`, never an empty string. The store
ignores an insert whose key already exists.

Dedup keys:

- Token message: the Claude message ID. One message can appear in several log
  entries with the same usage. The key prevents double counting.
- Provider event: built from the provider, organization, repository, item ID, the
  event kind and a change marker. Polling the same fact twice gives the same key.
  Two kinds on one item never share a key.
- Hook event: `NULL`. Each hook call is one event.

Retention: keep all data in version 1.

### Storage

- One SQLite file, `holk.db`, in the `holk` folder of the user data directory
  (`$XDG_DATA_HOME/holk` on Linux, or `~/.local/share/holk` if it is unset, empty or not an absolute path;
  `~/Library/Application Support/holk` on macOS,
  `%LOCALAPPDATA%\holk` on Windows).
- The daemon sets `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000` and
  `foreign_keys=ON` when it opens the file.
- The schema version is in `PRAGMA user_version`. Migration steps are in code and
  only go forward. The daemon runs missing steps at start, each in one transaction.
  Before it migrates, it copies `holk.db` to `holk.db.bak`.
- If the database is newer than the daemon, the daemon stops with an error.

## 7. AI usage tracking

- **Live state** comes from Claude Code hooks. Hooks must exit fast, use a short
  timeout, and fail silently. A broken hook must never slow or block a session.
  A hook sends its event as an HTTP POST to `http://127.0.0.1:<port>/api/hook`.
  `holk install` writes the port into the hook command. If the daemon is down, the
  hook exits silently and the event is lost. Token usage is not lost, because the
  daemon reads it from the session logs. The hook gives up after 1 second.
- **Session state**: running after a prompt, idle after a turn finishes, waiting for
  input after a permission or question prompt. The state "waiting" ends at the next
  prompt or turn end.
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

## 8. Provider tracking

A provider interface:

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

- One JSON file, `config.json`, in the `holk` folder of the user config directory
  (`$XDG_CONFIG_HOME/holk` on Linux, or `~/.config/holk` if it is unset, empty or not an absolute path;
  `~/Library/Application Support/holk` on macOS,
  `%APPDATA%\holk` on Windows). The dashboard writes it. The user may edit it by
  hand. It holds no secrets.
- The daemon reads the file at start. A hand edit applies after a restart.
- A missing file means defaults. The dashboard creates the file on the first save.
- An invalid file (bad JSON or bad values) stops the daemon with an error that names
  the file and the problem. The daemon never overwrites an invalid file.
- The dashboard writes the file atomically (temp file, then rename).
- Tokens are in the OS keyring only.
- Add-client and add-project flows: pick a path, read the git remote, pre-fill provider
  and repo, user confirms or edits.
- Colors: client color, project inherits unless overridden. Used for tags.
- Setting `port`: the port of the web server. Default: `24655`.
  If the port is busy, the daemon exits with a clear error. It does not pick
  another port, because the hooks need a fixed address.
- Setting `logLevel`: `error`, `warn`, `info` or `debug`. Default: `info`.
- Setting `activeGapMinutes`: the gap that ends an active period. Default: 5.
- Setting `prices`: the price table. Per model: price per million tokens for `input`,
  `output`, `cacheWrite` and `cacheRead`. A model with no price has no cost estimate.
- Other keys: `clients` (`id`, `name`, `color`, `ticketRegex`, `connections` with
  `id`, `provider`, `organization`) and `projects` (`id`, `clientId`, `name`, optional
  `color`, `ticketRegex` and `pollSeconds`, and `paths` with `path`,
  `connectionId`, `repo`).
- The daemon validates the file with its own checks and uses no schema library.
- Setting `mascot`: on or off (the owl). Default: on.

## 11. Security

- The web server listens on `127.0.0.1` only, on the configured `port`.
- Accept only the `Host` values `127.0.0.1:<port>` and `localhost:<port>`.
  Reject all other `Host` values.
- Reject requests with a wrong `Origin` header. The allowed `Origin` values are
  `http://127.0.0.1:<port>` and `http://localhost:<port>`. This blocks
  the browser from reading local data.
- Accept requests with no `Origin` header. Browsers send `Origin` on cross-site
  requests, so only non-browser clients (hooks, `curl`) arrive without it.
  `GET` requests must not change state.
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
- In one session log, 12 of 35 assistant entries shared a `message.id` with another
  entry. The shared entries had identical `usage` and different `uuid` values.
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
