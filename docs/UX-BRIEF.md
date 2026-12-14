# Holk: UX Brief

For the UX designer. Read `SPEC.md` for the full technical picture.
This brief names the needs and the data. It does not set the layout. The layout is
your decision.

## Who uses it

A consultant who works for several clients and projects in one day. They jump between
projects often. They run many AI sessions at the same time. Other consultants in the
same position will install it on their own machines. Each install has one user.

## Pain points to solve

1. **Scattered view.** Work sits in many places: several Azure DevOps organizations,
   GitHub, Bitbucket. There is no single place to see it all.
2. **Lost news.** Email notices for PRs and comments disappear in the noise.
3. **Lost AI sessions.** The user cannot tell which sessions run, wait for input or
   sit idle.
4. **Hidden AI usage.** Tokens, cost and time are not visible per client, project or
   ticket.

## Structure of the data

Client → Project → Path (repository). Ticket sits below the project.
Usage and history roll up at every level.

## What the app can show

**Live sessions**

- Session name or directory, client, project, ticket, branch.
- State: working, idle, waiting for input.
- Time since last activity.
- Tokens and estimated cost so far.

**Needs attention (provider events aimed at the user)**

- Review requested, comment on own PR, reply, mention, approval or rejection.
- Each item links to the PR or comment.
- Read and unread state.

**AI usage**

- Tokens (in, out, cache), estimated cost, active time.
- By client, project and ticket. Over a time range.
- A bucket named "Unassigned" for sessions that match no project. It needs a one-step
  action to assign them.

**History**

- A timeline of events per client or project: PRs opened, updated, merged, comments,
  reviews. Stored forever, so any date range is possible.

**Settings**

- Add and edit clients, projects, paths, provider connections.
- Add-project flow: pick a path, the app pre-fills provider and repo from the git remote,
  the user confirms.
- Colors: client color, project inherits unless overridden.
- Ticket regex: client default, project override.
- Notification rules and the pause control.
- Mascot on or off.

## Fixed rules

- The color of the client (or project) tags every row in every view.
- A click on a notification opens the PR or comment in the browser.
- The dashboard is a local web app. It must work in a normal browser window.
- A tray icon with a small menu exists: Open dashboard, Pause notifications for 1 hour,
  Quit. It is optional, because some desktops have no tray.

## Mascot

- A pixel-art owl, supplied as a sprite sheet (4 × 4 grid): idle, happy with eyes
  closed, walking, flying.
- Users can turn it off. It must never be required to use the app.
- Possible meaning of poses (for you to decide): idle means nothing new, flying means a
  new notification, happy means a PR merged or approved, walking means a session works.
- The default is on. Open: where it appears and if it animates.

## Open questions for the designer

1. What is on the home screen? One screen with several panels, or separate views?
2. How does the user move between client, project and ticket levels?
3. How does the user see "what changed since I last looked"?
4. How are many live sessions shown when 10 or more run at once?
5. How does the Unassigned bucket stay visible without feeling like an error?
6. What does the empty state look like for a new install with no projects?

## Constraints

- Single user, local only. No login screen.
- Dark and light mode follow the OS.
- Data volume is small per user, but history grows without limit.
