# Holk: Specification

Status: draft v0.1. UX owns the layout of the dashboard and settings UI (see
`ux/dashboard.md`, `ux/clients.md` and `ux/trends.md`).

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
- AI usage trends over time, on their own dashboard page.
- A history of what happened in each project.

## 3. Non-goals (version 1)

- Multi-user or shared server. One install serves one user on one machine.
- GitHub and Bitbucket providers. The interface exists, only Azure DevOps is built.
- AI tools other than Claude Code.
- Pipeline and build results.
- Data pruning.
- Tested support for macOS and Windows. The code is written for them, tested on Linux.
  The keyring, and so providers and notifications, work on Linux only in version 1
  (ADR 0006, ADR 0009).
  Autostart also works on Linux only in version 1.

## 4. Concepts

- **Client**: a customer. Holds provider connections, a color, a default ticket regex.
- **Project**: belongs to one client. Holds paths. May override color and ticket regex.
- **Path**: a directory on disk, in one project. Has at most one provider connection. A
  path without one counts AI use only. The organization and repository pre-fill from the
  git remote.
- **Provider connection**: a provider account for one client (for example one Azure
  DevOps organization). Has its own token in the OS keyring, stored under the connection
  `id`. Connections never share a token.
- **Ignored folder**: a directory on disk whose AI sessions Holk does not show or count,
  for example private work. It belongs to no client or project.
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
- **Notifier**: OS desktop notifications. Linux only in version 1.
- **Tray** (optional): a small icon with the menu items "Open dashboard" and "Quit".
  It runs as a thin layer. On Windows and macOS it runs in a small helper process. If it
  fails or the desktop has no tray, the daemon keeps running.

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
- Step 2 and 3 endpoints, and step 4 where marked. The daemon applies path, ticket, cost and active-time rules
  when it reads (SPEC 6). The dashboard polls every 2 seconds. There is no push in
  version 1.
  - `from` and `to` are UTC milliseconds. The range is `[from, to)`. The default `to`
    is now. The default `from` is `to` minus 24 hours. A bad value gives 400.
    A range longer than 32 days gives 400, so one read cannot block the daemon for long.
    For a longer period, the client requests adjacent ranges one at a time and adds the
    rows with the same keys. `cost` stays `null` only if it is `null` in all parts.
    `unpricedModels` is the union.
  - `GET /api/usage?groupBy=client|project|ticket` (default `project`) returns
    `{"rows":[...]}`. A row holds the group keys down to its level (`clientId`,
    `projectId`, `ticket`) and `input`, `output`, `cacheWrite`, `cacheRead`, `cost`,
    `unpricedModels` and `activeMs` (see Time spent in SPEC 7). Keys below the group level are absent. A `null`
    key means "Unassigned" (no project) or "no ticket".
  - `GET /api/sessions` returns `{"sessions":[...]}`, newest `lastTime` first. It lists
    each session with any event in the range. Fields: `id`, `state`, `path`, `branch`,
    `clientId`, `projectId`, `ticket`, `firstTime`, `lastTime` and the same totals as a
    usage row. `path` comes from the latest event in the range. `branch` and `ticket`
    come from the latest event in the range that has a branch, because hook events have
    none. Totals cover the range only.
  - `state` is `running`, `idle`, `waiting`, `ended` or `unknown`. It comes from the
    latest hook event at any time, not only inside the range. `unknown` means no hook
    event yet. A session whose last event of any kind is older than 4 hours is
    `ended`, so a crashed session does not stay `running`.
  - `cost` is the sum of the priced tokens in USD, labelled as an estimate. `unpricedModels`
    lists the models left out of `cost`. `cost` is `null` if no token in the row has a
    price.
  - `POST /api/assign` with `{"path","projectId"}` adds a path rule to an existing
    project. The daemon stores the main repository root of `path` (from git, else from
    `path_roots`, else `path` itself). From step 4, if the git remote is in an organization of the
    project's client, it also stores `connectionId` and `repo`. If not, the assign still
    succeeds. It returns `{"path","projectId","connectionId","repo","remote"}`.
    `connectionId` and `repo` are `null` if not set. `remote` is as in
    `POST /api/folder` and shows why. It gives 400 for a bad field or an unknown
    project, 405, 409 if the path is already a rule or ignored, or the config file is
    invalid, and 413 for a body over 64 KB.
  - `POST /api/ignore` with `{"path","ignored"}` adds (`true`) or removes (`false`) an
    ignored folder. To add, the daemon stores `path` itself, not its repository root,
    with a leading `~` replaced as in SPEC 10. To remove, `path` is the stored value. The response is 204,
    also if nothing changes. It gives 400 for a bad field, 405, 409 if the path is
    already a project rule or the config file is invalid, and 413 for a body over 64 KB.
  - `GET /api/config` (step 4) returns `{"mascot","clients","projects","ignoredPaths"}` in the form of SPEC 10.
    Each connection also has `tokenState`: `missing`, `unchecked`, `ok` or `refused`.
    The daemon keeps the states in memory. A read does not open the keyring. The state
    is `unchecked` after a start, after a new token, or if the keyring cannot be read. A
    failed network call does not change it.
  - `POST /api/config` (step 4) with one or more of `mascot`, `client` and `project` saves them
    in one write. `client` and `project` are whole entries in the form of SPEC 10. The
    page creates each `id`. A known `id` replaces the entry, and a new one adds it. The
    daemon stores only the SPEC 10 keys. A connection may also have `token`. An empty or
    absent `token` keeps the stored one. The daemon removes `token` from the entry,
    saves it in the keyring, then writes the file. It checks the token with the provider
    after it responds. The response is 204. It gives 400 for a bad field, a
    `connectionId` that the project's client does not have, or a saved connection that
    is left out; 409 if a path is in the config twice or is ignored, or the config file is invalid; 503
    if the keyring is not available (also if it is locked, or the platform is not Linux).
    After a 503, nothing is saved.
  - `POST /api/delete` (step 4) with `{"projectId"}` or `{"clientId"}` deletes an empty project
    or client. The response is 204. It gives 400 for an unknown id and 409 if the
    project has paths, the client has projects or the config file is invalid. For a
    client, the daemon first deletes the tokens of its connections. If the keyring is
    not available, it gives 503 and deletes nothing.
  - `POST /api/folder` (step 4) with `{"path"}` returns `{"path","exists","remote"}`. In the
    request, `~` or a leading `~/` means the home folder. `path` in the response is the
    main repository root, found as in `POST /api/assign`. `remote` comes from the
    git remote `origin`. It is `null` if there is none or git cannot read the folder,
    `{"host"}` for another host, and `{"host","organization","repo"}` for Azure DevOps.
    The response and the logs never hold the remote URL, because it can contain a
    password. It changes nothing.
  - These three `POST` endpoints also give 405, and 413 for a body over 64 KB.
  - `POST /api/hook`: the body is `HookPost` (ADR 0002), checked by hand. `kind` is one
    of the five hook kinds. `sessionId` and `cwd` are non-empty strings. Extra fields
    are ignored. The response is 204 on success, 400 for bad JSON or a bad field, 405
    for the wrong method and 413 for a body over 64 KB. The daemon resolves the path
    root after it responds.
  - `GET /api/news` (step 6) returns `{"items":[...],"failedRepos":[...]}`, newest `time`
    first. It lists provider events with `forMe` true: unread ones with a `time` in the
    last 14 days, and read ones with a `time` in the last 7 days. Fields: `id`, `kind`,
    `time`, `title`, `author`, `url`, `repo`, `clientId`, `projectId`, `read`, and `vote`
    for a vote. A project matches if one of its paths has the event's organization and
    `repo`. If several match, the first in the config file wins. Events with no match are
    left out. A review request on a closed pull request counts as read. `failedRepos`
    lists each polled `repo`, in the form of SPEC 6, whose last 2 polls failed, or that
    has no token. The daemon keeps it in memory.
  - `POST /api/read` (step 6) with `{"id"}` marks one item read. The response is 204,
    also if the item is already read or unknown. It gives 400 for a bad field, 405 for
    the wrong method and 413 for a body over 64 KB.
- `GET /` redirects to `/clients.html` until the dashboard screen exists. Other `GET`
  paths outside `/api` return a web file from a fixed set that the daemon reads at start,
  or 404.

### Tooling

- Package manager: pnpm. Node 24.15 or later. SQLite: built-in `node:sqlite` (ADR 0001).
- Web server: built-in `node:http` in version 1.
- Web UI: TypeScript without a framework, bundled with `rolldown` (ADR 0008).
- Tests: Vitest. Lint and format: Biome. One config for each, at the repo root.

## 6. Data model

Raw events are append-only. Stored totals do not exist. Rules (path to project, branch
to ticket) are applied when reading, so a rule change also fixes old data.

Event kinds:

- Session: started, stopped, prompt submitted, turn finished (idle), waiting for
  input, message with token usage.
- Provider: PR opened or updated, review requested, comment, reply, mention,
  approval or rejection, PR completed or abandoned.

Events live in one table, `events`. Three helper tables, `log_files`, `path_roots` and `read_events`,
hold no events (see Storage). Each `events` row stores: `time` (UTC, milliseconds),
`kind`, `item_id` (session ID or provider item ID), `path` (sessions) or `repo` (provider, as `<organization>/<project>/<repository>`),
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

Deleting a project or client deletes no events. A path or `repo` that is added again
gets its old events back.

### Storage

- The table `read_events` holds the ids of the provider events that the user has read.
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
- The migrations add indexes on `events(kind, time)` and `events(kind, item_id, time)`.
- Table `log_files` (`path` primary key, `offset`) holds the read progress of the log
  reader. It is not an event, so it is not append-only.
- Table `path_roots` (`path` primary key, `root`) holds the main repository root of each
  session path that git could resolve. It is a fact, not a rule. It is not append-only.

## 7. AI usage tracking

- **Live state** comes from Claude Code hooks. Hooks must exit fast, use a short
  timeout, and fail silently. A broken hook must never slow or block a session.
  A hook sends its event as an HTTP POST to `http://127.0.0.1:<port>/api/hook`.
  `holk install` writes the port into the hook arguments. If the daemon is down, the
  hook exits silently and the event is lost. Token usage is not lost, because the
  daemon reads it from the session logs. The hook gives up after 1 second.
- **Hook command**: `command` is the absolute path of Node. `args` is
  `["<absolute path>/dist/hook.js", "<port>"]`. No shell runs. The hook reads one JSON
  object from stdin and maps `hook_event_name`: `SessionStart` to `session.started`,
  `SessionEnd` to `session.stopped`, `UserPromptSubmit` to `session.prompt`, `Stop` to
  `session.idle`, and `Notification` with `notification_type` `permission_prompt` or
  `elicitation_dialog` to `session.waiting`. It drops all other input. It posts
  `HookPost` with `session_id` as `sessionId`, and `cwd`. It never prints to stdout and
  always exits 0. It quits after 1 second, including the stdin read. If the port
  argument is missing or bad, it exits silently.
- **Hook entries** go in the user-level `~/.claude/settings.json`: one entry with the
  hook command, `type: "command"` and `timeout: 2` on each of the five events, with no matcher.
- **Session state**: running after a prompt, idle after a turn finishes, waiting for
  input after a permission or question prompt. The state "waiting" ends at the next
  prompt or turn end.
- **Usage** (tokens in, out, cache) comes from the session logs.
- **Log reader**: at start and every 2 seconds, the daemon finds `*.jsonl` files under
  `~/.claude/projects`, including subfolders (subagent logs). It reads each file from its
  saved byte offset and only processes complete lines. It saves the offset after it
  stores the events and the path roots. If a file is shorter than its offset, the reader starts again at 0.
  Each assistant entry with `message.id` and `message.usage` gives one `session.message`
  event: `time` from `timestamp`, `itemId` from `sessionId`, `path` from `cwd`, `branch`
  from `gitBranch`. The reader skips all other entries and all lines it cannot parse.
- **Project mapping**: when the daemon first sees a session path in a run, it asks git
  for the main repository root and saves it in `path_roots`. If git fails, it keeps the
  saved root. When reading, a project path matches if it is a whole-folder prefix of the
  session path or of its saved root. The longest match wins. So a worktree maps to its
  main repository, also after its folder is deleted. Reads do not run git. A worktree
  outside the repository that was deleted before the daemon saw it is "Unassigned" until
  the user assigns it.
- **Ignored folders**: an ignored path matches like a project path. The longest match
  among project paths and ignored paths wins, so a project inside an ignored folder
  still counts. `/api/usage` and `/api/sessions` leave out events that an ignored path
  wins. The events are still stored, so removing the path brings them back.
- **Ticket mapping**: a regex on the branch name, per message, so a branch switch
  inside a session is counted right. The client holds the default regex. A project
  can override it.
  One match may take at most 100 ms. If a match takes longer, the daemon stops using
  that regex until it restarts, logs one warning that names the client or project, and
  gives "no ticket" for its branches. A slow regex must never block the daemon.
- **Unassigned**: a session with no matching path goes to an "Unassigned" bucket.
  One action (`POST /api/assign`) assigns it to an existing project and saves a path
  rule. The rule applies at once, also to old data.
- **Time spent**: active time. It comes from `session.message` events only. In one
  session, two events that follow each other with a gap of at most `activeGapMinutes`
  give an active interval. A longer gap counts zero. The interval takes the project and
  ticket of its first event. The read endpoints cut intervals at `from` and `to`. A row
  counts overlapping intervals once (wall-clock time). Three parallel sessions for one
  hour give one hour, and ticket rows can add up to more than their project row. Hooks
  do not change active time.
- **Cost**: tokens times a local, editable price table per model. Label as estimate.
- **Rollups**: client, project, ticket.

## 8. Provider tracking

A provider interface:

- check a token
- poll one repository and return its events (pull requests, comments, review requests,
  votes)

Only the Azure DevOps provider is built. Polling every 2 minutes by default, set per
project, with back-off on errors and rate limits. There is one poll per connection and
`repo`, at the shortest `pollSeconds` of the projects that share it.

## 9. Notifications

- Only events aimed at the user: review requested, comment on own PR, reply to own
  comment, mention.
- Votes on the user's own PR appear in the dashboard only. Session events and failed
  polls give no notification.
- Events not aimed at the user are stored, for a later project page.
- An event notifies once: when a poll first stores it, and only if `GET /api/news` lists
  it as unread. This also holds for the first poll and the first poll after a restart.
- If one poll gives more than 3, one summary replaces them.

| Event                   | Title                               | Body                                       |
| ----------------------- | ----------------------------------- | ------------------------------------------ |
| Review requested        | `{project}: Review requested`       | `{author} wants your review of “{title}”.` |
| Comment on own PR       | `{project}: Comment on your PR`     | `{author} commented on “{title}”.`         |
| Reply                   | `{project}: Reply to you`           | `{author} replied to you on “{title}”.`    |
| Mention                 | `{project}: Mention`                | `{author} mentioned you in “{title}”.`     |
| More than 3 in one poll | `{project}: {n} pull request items` | `Open the dashboard to see them.`          |

- Names and titles are plain text. If the notification server reads markup, the notifier
  escapes `&`, `<` and `>` in the body.
- A click opens the PR URL in the default browser and marks the item read. A click on a
  summary opens the dashboard and marks nothing read.
- Where the server cannot report clicks, a click does nothing. The item stays unread in
  the dashboard. A click also does nothing after the daemon stops.
- A notification that fails gives one log warning, without the title or author. There is
  no retry. It never delays or fails a poll.
- There is no setting to turn notifications off. The user can use the desktop's own.
- The tray menu can pause notifications for 1 hour (a later step).

## 10. Configuration

- One JSON file, `config.json`, in the `holk` folder of the user config directory
  (`$XDG_CONFIG_HOME/holk` on Linux, or `~/.config/holk` if it is unset, empty or not an absolute path;
  `~/Library/Application Support/holk` on macOS,
  `%APPDATA%\holk` on Windows). The daemon writes it, on request from the dashboard. The user may edit it by
  hand. It holds no secrets.
- The daemon reads the file at start. A hand edit applies after a restart or at the
  next daemon write. `port` and `logLevel` apply only after a restart.
- A missing file means defaults. The daemon creates the file on the first save.
- An invalid file (bad JSON or bad values) stops the daemon with an error that names
  the file and the problem. The daemon never overwrites an invalid file.
- The daemon reads the file again, makes the change, writes a temp file in the same
  folder, checks it with the start-up checks, then renames it over the file. If the file
  on disk is invalid, the daemon does not write and returns 409.
- Tokens are in the OS keyring only. An Azure DevOps token needs the scope Code (read).
- Add-client and add-project flows: pick a path, read the git remote, pre-fill provider
  and repo, user confirms or edits.
- Colors: client color, project inherits unless overridden. Used for tags.
- Setting `port`: the port of the web server. Default: `24655`.
  If the port is busy, the daemon exits with a clear error. It does not pick
  another port, because the hooks need a fixed address.
  After a change, run `holk install` again.
- Setting `logLevel`: `error`, `warn`, `info` or `debug`. Default: `info`.
- Setting `activeGapMinutes`: the gap that ends an active period. Default: 5.
- Setting `prices`: the price table. Per model: price per million tokens, in US dollars (USD), for `input`,
  `output`, `cacheWrite` and `cacheRead`. A model with no price has no cost estimate.
- Other keys: `clients` (`id`, `name`, `color`, `ticketRegex`, `connections` with
  `id`, `provider`, `organization`) and `projects` (`id`, `clientId`, `name`, optional
  `color`, `ticketRegex` and `pollSeconds`, and `paths` with `path` and
  optional `connectionId` and `repo`).
- `ignoredPaths`: a list of absolute paths, default empty. The daemon ignores any other
  entry. A path cannot be both here and in a project. A file with such a path, or
  with an `ignoredPaths` that is not a list of strings, is invalid.
- `path` in `paths` is absolute. The daemon ignores a rule with any other path, also one
  with `~`. When the dashboard saves a path, the daemon replaces a leading `~` with the
  home directory. Any other path that is not absolute gives 400. A new path is stored as
  its main repository root, as in `POST /api/assign`. A saved path stays as it is.
- `provider` is `azure-devops`. An Azure DevOps `organization` has only letters, digits
  and hyphens. `repo` is `<project>/<repository>`, without URL encoding.
- Each connection `id` is unique in the file.
- A change from the dashboard applies at once.
- `ticketRegex` is a JavaScript regular expression. The start-up check only tests that
  it compiles. The time limit in section 7 covers slow patterns.
- The daemon validates the file with its own checks and uses no schema library.
- Setting `mascot`: on or off (the owl). Default: on.

## 11. Security

- The web server listens on `127.0.0.1` only, on the configured `port`.
- Accept only the `Host` values `127.0.0.1:<port>` and `localhost:<port>`.
  Reject all other `Host` values.
- Reject requests with a wrong `Origin` header. The allowed `Origin` values are
  `http://127.0.0.1:<port>` and `http://localhost:<port>`. This blocks
  the browser from reading local data.
- Accept requests with no `Origin` header. Hooks and `curl` send none. A browser also
  sends none for some cross-site `GET` requests, for example an image. So `GET` requests
  must not change state, and must not take a filesystem path.
- Every response has a Content Security Policy that allows only the daemon's own files,
  blocks inline scripts and styles, and blocks framing (ADR 0008).
- Tokens never go in the config file, the database or the logs. The web server accepts a
  token but never returns one, also not in an error.
- The installer shows the change to the Claude Code settings and asks before it
  writes the hooks.

## 12. Install

- `npm install -g holk`, then `holk install`. Command name: `holk`. No admin rights.
- The build bundles all workspace packages into the `holk` package. Users install
  one package. The workspace is a development structure only.
- `holk install` writes the Claude Code hook entries (SPEC 7). On Linux it also writes
  and enables the systemd user unit `holk.service`, in `$XDG_CONFIG_HOME/systemd/user`
  or `~/.config/systemd/user`. On other platforms it says that autostart is not
  available and names `holk start`.
- It uses the absolute path of the Node that runs it and of its own files. Run it again
  after a change of Node version, install folder or `port`.
- It shows the hook entries that it removes and adds, and the unit file. It shows no
  other settings. It asks once. Only `y` or `yes` writes. Without a terminal it writes
  nothing and exits 1.
- It replaces earlier Holk hook entries, also hand-added ones: command hooks that run
  `holk/dist/hook.js`. It keeps all other settings. If nothing changes, it does not
  write the settings file.
- A missing settings file counts as empty. Holk writes a temp file, then renames it. It
  keeps the file mode and follows a symlink. If the file is invalid, or changes while
  Holk waits for the answer, Holk exits 1 and does not write it.
- It exits 1 before it writes if `CLAUDE_CONFIG_DIR` is set, `config.json` is invalid,
  or another service uses the port.
- The unit runs `holk start` in the graphical session and logs to the journal
  (`journalctl --user -u holk`). It restarts after a failure, at most 5 starts in 60
  seconds. It does not restart after `holk stop` or "Quit". Stopping it does not close
  a browser that Holk opened. It holds `XDG_CONFIG_HOME` and `XDG_DATA_HOME` if they
  are set at install.
- `holk install` stops a running Holk, starts the unit, and waits up to 10 seconds for
  `GET /api/status`. If there is no answer, it names the log command and exits 1.
- `holk uninstall` shows the change and asks in the same way. It removes the hook
  entries, and stops and removes the unit. It keeps the config, data and tokens. Run it
  before `npm uninstall -g holk`.

## 13. Build order

1. Skeleton: daemon, SQLite, config file, web server with Host and Origin checks.
2. AI usage: hooks, log reader, project and ticket mapping, cost, active time. Until
   step 8, add the hook entries by hand.
3. Session overview (live state).
4. Keyring, Azure DevOps provider, polling, event store, and the endpoints for config,
   delete and folder.
5. Notifier and click-to-open.
6. Dashboard UI and settings UI from the UX designs.
7. Tray and mascot.
8. Installer and autostart.

Steps 2 and 3 come first because they are local and need no tokens.

## 14. Facts

Verified on the developer machine (Fedora, Sway on Wayland, Node 24, 2026-12-14):

- Claude Code session logs (`~/.claude/projects/**/*.jsonl`) hold, on each assistant
  entry: `message.usage` (`input_tokens`, `output_tokens`,
  `cache_creation_input_tokens`, `cache_read_input_tokens`), `gitBranch`, `cwd`,
  `sessionId`, `timestamp` and `message.model`. Checked on one recent session file
  (40 assistant entries, all with `gitBranch`).
- In one session log, 12 of 35 assistant entries shared a `message.id` with another
  entry. The shared entries had identical `usage` and different `uuid` values.
- The notification servers `mako` (Sway) and GNOME Shell 50.6 (the machine on
  2026-12-24) report the `actions` capability, so click handling through D-Bus is
  possible.
- A StatusNotifierWatcher is on the session bus, so tray icons work on this desktop.

- 83 of 126 local log files were subagent logs, at
  `<project>/<sessionId>/subagents/agent-*.jsonl`. Their entries have `isSidechain: true`,
  the parent `sessionId` and their own `message.usage`. The glob `*/*.jsonl` misses them.
  No message ID appeared in more than one file.
- Active time on 1.2 days of real logs (42 sessions, no hooks): hooks add about 3%.
  Summing parallel sessions shows up to 25% more than wall-clock time on one day. The
  gap setting matters most: gaps of 3, 5, 10 and 15 minutes give 6.8, 8.4, 10.7 and
  12.0 hours over the two days.
- Log volume: 46 MB in 1.2 days, about 1.1 GB in 30 days (estimate).
- Read cost of `/api/usage` (synthetic events, in-memory store, 2026-12-21): 21,000
  events take about 130 ms and 255,500 take about 1.7 s. Local logs gave about 700
  unique messages per active day, and 1,856 on the busiest day.

Not verified:

- Whether `--resume` or `--fork-session` copies messages into a new file.
- Whether `CLAUDE_CONFIG_DIR` moves the logs.
- A file replaced at the same path with a larger size. Size alone does not detect it.

- An end-to-end notification click (the capability exists, no click was tested).
- Notifications on macOS and Windows.
- Click signals from `mako` and KDE.
- Tray support on other desktops. GNOME needs the AppIndicator extension.
- The log format on other machines or other Claude Code versions. Treat it as an
  unstable, unofficial format. The reader must skip entries it cannot parse.
- Bundling the workspace into one npm package.
- A locked keyring, KWallet and KeePassXC.
- The tray on Windows and macOS.
- Package name `holk` is free on npm. No trademark or domain check was done.

## 15. Open items

- None.
