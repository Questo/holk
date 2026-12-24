# Holk 🦉

A local dashboard for consultants who work across many clients and projects.

Holk runs in the background on your machine. It collects pull request activity and
AI usage in one place and sends clickable desktop notifications for the events that
matter to you.

_Holk_ is Swedish for a nest box: the small wooden house that birds, such as owls,
live in. Holk is the home for your owl.

> **Status:** early development. Version 1 works on Linux with Claude Code and Azure
> DevOps. The package is not published yet, so you run it from a clone.

## What it does

- Shows live AI sessions: working, idle, or waiting for input.
- Tracks AI usage (tokens, estimated cost, active time) per client, project and ticket.
- Collects pull request activity from Azure DevOps.
- Sends clickable desktop notifications for events aimed at you (Linux).
- Lets you add, edit and delete clients and projects in the dashboard.
- Shows a tray icon to open the dashboard or quit, if your desktop has a tray.
- Has an owl guide, Pellet, in the dashboard. You can turn it off.

## Install

You need Node 24.15 or later and pnpm.

```sh
pnpm install
pnpm build
node apps/holk/dist/holk.js install
```

`install` shows the Claude Code hooks it will add to `~/.claude/settings.json` and,
on Linux, the systemd user service that starts Holk when you log in. It asks before
it writes. Run it again if you change the Node version, move the clone or change the
port. macOS and Windows are not supported yet: notifications and the keyring are Linux only.

Then open <http://127.0.0.1:24655/>.

## Commands

Run each as `node apps/holk/dist/holk.js <command>`.

| Command     | What it does                                     |
| ----------- | ------------------------------------------------ |
| `start`     | Runs Holk in the foreground.                     |
| `stop`      | Stops the running Holk.                          |
| `status`    | Tells whether Holk is running.                   |
| `install`   | Adds the hooks and, on Linux, autostart.         |
| `uninstall` | Removes them. Your config, data and tokens stay. |

Logs of the service: `journalctl --user -u holk`.

## Azure DevOps

Add a client and a project in the dashboard. You need a personal access token with
the scope **Code (read)**. Holk stores it in your OS keyring, never in a file.

## Not in version 1

GitHub and Bitbucket, AI tools other than Claude Code, more than one user per
install. Everything stays on your machine.

## Docs

- [`docs/SPEC.md`](docs/SPEC.md): the full specification.
- [`docs/UX-BRIEF.md`](docs/UX-BRIEF.md): the brief for the UX designer.
- [`docs/adr/`](docs/adr/): architecture decision records.
- [`docs/team-flow.md`](docs/team-flow.md): how the agent team builds features.

## License

[MIT](LICENSE)
