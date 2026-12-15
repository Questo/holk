# Holk 🦉

A local dashboard for consultants who work across many clients and projects.

Holk runs in the background on your machine. It collects pull request activity and
AI usage in one place and sends clickable desktop notifications for the events that
matter to you.

_Holk_ is Swedish for a nest box: the small wooden house that birds, such as owls,
live in. Holk is the home for your owl.

> **Status:** early development. The daemon, the local web server and the `start`,
> `stop` and `status` commands exist. The hook, the providers and the dashboard are
> not finished. See [`docs/`](docs/).

## What it will do

- Show all live AI sessions: working, idle, or waiting for input.
- Track AI usage (tokens, estimated cost, active time) per client, project and ticket.
- Collect pull requests, comments and reviews from your git providers.
- Notify you only about events aimed at you.
- Keep a history of what happened in each project.
- Show an optional owl mascot. You can turn it off.

## Version 1 scope

- Claude Code only.
- Azure DevOps first. GitHub and Bitbucket follow through a provider interface.
- One user per install. Everything stays on your machine.
- Tested on Linux.

## Docs

- [`docs/SPEC.md`](docs/SPEC.md): the full specification.
- [`docs/UX-BRIEF.md`](docs/UX-BRIEF.md): the brief for the UX designer.
- [`docs/adr/`](docs/adr/): architecture decision records.
- [`docs/team-flow.md`](docs/team-flow.md): how the agent team builds features.

## License

[MIT](LICENSE)
