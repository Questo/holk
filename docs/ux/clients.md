# Clients & projects

## Status

draft

## Goal

"Does every folder I work in belong to the right client, and can Holk read its pull
requests?"

The page is one list: folders without a project, then each client with its projects, then
ignored folders.
The large nesting box and Pellet stay at the left, as on the
[dashboard](dashboard.md). Adding and editing happen in a form that takes the place of
the list.

[`prototypes/clients.html`](prototypes/clients.html) shows the look. Where it differs
from this text, this text wins. The differences are listed under
[Changes from the prototype](#changes-from-the-prototype).

Header, theme, color tokens, small and large nesting box, bubble, sprite poses, sway and
mascot-off behavior are as in [dashboard.md](dashboard.md#theme). Only what differs is
written here.

## Data

| Item                                                                            | Source                                                                                              |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Client name, color, ticket pattern, organizations                               | [SPEC 10](../SPEC.md#10-configuration), [Web API](../SPEC.md#web-api), `GET` and `POST /api/config` |
| Project name, client, folders, repository, color, ticket pattern, `pollSeconds` | The same                                                                                            |
| Show Pellet                                                                     | The same, `mascot`                                                                                  |
| Access token, write only                                                        | [SPEC 11](../SPEC.md#11-security), OS keyring. `POST /api/config`, `token`                          |
| Token state: saved, missing, refused, not checked                               | `GET /api/config`, `tokenState`                                                                     |
| Folder, organization and repository from the git remote                         | `POST /api/folder`                                                                                  |
| Folders without a project, with last session and branch                         | [Web API](../SPEC.md#web-api), `/api/sessions` for the last 30 days, rows with `projectId` null     |
| Assign a folder                                                                 | Web API, `POST /api/assign`                                                                         |
| Ignored folders                                                                 | [SPEC 10](../SPEC.md#10-configuration), `GET /api/config`, `ignoredPaths`                           |
| Ignore a folder, stop ignoring it                                               | [Web API](../SPEC.md#web-api), `POST /api/ignore`                                                   |
| Connection and repository filled in on assign, or why not                       | `POST /api/assign`, `connectionId`, `repo` and `remote`                                             |
| Delete a project, a client and its tokens                                       | `POST /api/delete`                                                                                  |
| Branches for the ticket preview                                                 | `/api/sessions`, `branch`                                                                           |

## Layout

### Wide window (over 860 px)

```
+--------------------+---------------------------------------------------------+
|         |          | h(o)lk   Dashboard  Trends  Clients & projects          |
|       __|__        |                                                         |
|    __/     \__     | Clients & projects                        [Add project] |
|   /  .-----.  \    |                                                         |
|   | (  OWL  ) |    | Folders without a project  2                            |
|   |  '-----'  |    | [ ] csv-cleanup   [Set up project] [Assign v] [Ignore]  |
|   |   =====   |    |     ~/sandbox/csv-cleanup        Last session 19 min ago|
|   '-----------'    | [ ] csv-tools     [Set up project] [Assign v] [Ignore]  |
|         ^          |     ~/oss/csv-tools            Last session 2 weeks ago |
|  .--------------.  |                                                         |
|  | I have no    |  | [!] Kornhuset            [Paste a new token] [Edit]     |
|  | working token|  |  |  kornhuset                                           |
|  | for Korn...  |  |  |  Token refused. No pull request news from kornhuset. |
|  | [Paste token]|  |  [ ] Web shop                                   [Edit]  |
|  | [Next 1 of 3]|  |      ~/work/kornhuset-shop  kornhuset / kornhuset-shop  |
|  '--------------'  |                                                         |
|                    | [ ] Havneby Port                                [Edit]  |
|                    |  |  havneby, port-shared               Tickets HAV-\d+  |
|                    |  [ ] Berth planner                              [Edit]  |
|                    |      ~/work/berth-planner   havneby / berth-planner     |
|                    |                                                         |
|                    | Ignored folders  1                                      |
|                    | ~/oss/dotfiles                         [Stop ignoring]  |
|                    |                                                         |
|                    | [x] Show Pellet                                         |
+--------------------+---------------------------------------------------------+
```

The brackets are small nesting boxes. The line under a client box is the pole that its
projects hang on. The list is at most about 920 px wide. There is no third column.

### Forms

```
Edit Meter portal

Project name   [Meter portal            ]
Client         [Vintervolt Nett        v]
Folder         [/home/me/work/meter-portal]
Pull requests from [vintervolt v]  Repository [meter-portal]   Remove
Folder         [/home/me/work/meter-api   ]
Pull requests from [vintervolt v]  Repository [meter-api]      Remove
Add another folder
Color          [Same as client] [box][box][box][box][box][box][box][box]
Ticket pattern [NET-\d+                 ]
               fix/NET-1841-export-timeout  NET-1841
Check pull requests every (minutes) [2]

[Save]  Cancel

To delete this project, remove its folders and save.
```

```
Edit Havneby Port

Client name    [Havneby Port            ]
Color          [box][box][box][box][box][box][box][box]
Ticket pattern [HAV-\d+                 ]
               feature/HAV-212-tide-windows  HAV-212
-- havneby -----------------------------------------
Azure DevOps organization [havneby  ]  Access token [          ]
                                       Saved in your keyring.
-- port-shared -------------------------------------
Azure DevOps organization [port-shared]  Access token [        ]
                                         Saved in your keyring.
Add another organization
Tokens go to your system keyring, never to a file.

[Save]  Cancel

To delete this client, delete its projects first.
```

When the project or client is empty, a "Delete project" or "Delete client" button
stands in place of that last line.

A new project form keeps color, ticket pattern and timing under a closed disclosure,
"Color, tickets and timing".

### Narrow window (860 px and down)

```
+--------------------------------------+
| h(o)lk Dashboard Trends Clients&proj.|
|  /^^^\   I have no working token     |
|  |OWL| < for Kornhuset.              |
|  '---'   [Paste token] [Next 1 of 3] |
| Clients & projects                   |
| [Add project]                        |
| Folders without a project  2         |
| [ ] csv-cleanup                      |
|     ~/sandbox/csv-cleanup            |
|     Last session 19 min ago          |
|     [Set up project] [Assign v]      |
|     [Ignore]                         |
| [!] Kornhuset                        |
|     Token refused. ...               |
|     [Paste a new token] [Edit]       |
+--------------------------------------+
```

Paths wrap. Side facts and row actions move under the name. Form fields are one column.

### Layout choices

- One list instead of separate pages for clients and projects: there are few of each, and the hierarchy is visible.
- Folders without a project first: they are the only rows that wait for a decision.
- Ignored folders last, as plain paths with no box: they need nothing and belong to no client.
- Projects hang under their client: the color and the pole show ownership without a column.
- Actions on the rows as well as in the bubble: editing is the job of this page, and on a narrow window the bubble is out of view.
- One "Add project" button and no "Add client": [SPEC 10](../SPEC.md#10-configuration) starts both flows from a path, and a client without a project does nothing.
- The form replaces the list: it gets the full width, and there is one thing to do.
- Delete sits last in the edit form, not on the rows: it is rare and cannot be undone.
- Color, tickets and timing are closed on a new project: the defaults are enough.

### Owl

The queue is: organizations with a refused or missing token, then folders without a
project. "Next" and row clicks work as on the dashboard. Ignored folders are not in the
queue, and clicking one does not change the bubble.

A lit hole means "needs you": only token problems light it. A folder without a project
has a dark hole and bare wood. The user may never want to assign it, and it must not
feel like an error (brief, question 5). With the mascot off, the large hole shows the
number of token problems, or nothing.

| Bubble about               | Text                                                                                              | Actions                                 | Pose        |
| -------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------- | ----------- |
| Token refused              | "Azure DevOps refused the token for {client}, so I get no pull request news from {organization}." | "Paste a new token"                     | head tilt   |
| Token missing              | "I have no token for {organization}, so I get no pull request news from there."                   | "Paste a new token"                     | head tilt   |
| Folder, known organization | "{directory} has AI sessions but no project. Its git remote points to {client}."                  | "Set up project", assign list, "Ignore" | head tilt   |
| Folder, other              | "{directory} has AI sessions but no project."                                                     | "Set up project", assign list, "Ignore" | head tilt   |
| Client                     | "{client} has {n} projects. This is their color everywhere in Holk."                              | "Edit client"                           | idle        |
| Project with news          | "{project} has {n} folders. I check its pull requests every {m} minutes."                         | "Edit project"                          | idle        |
| Project without            | "{project} has {n} folders. I count your AI use there."                                           | "Edit project"                          | idle        |
| Project without folders    | "{project} has no folders, so there is nothing to count. Add one, or delete the project."         | "Edit project"                          | idle        |
| Nothing to do              | "Everything is set up: {p} projects for {c} clients."                                             | none                                    | eyes closed |
| Just saved or assigned     | See Copy                                                                                          | none                                    | happy hop   |
| Assigned, no pull requests | See Copy                                                                                          | "Edit project" or "Edit client"         | happy hop   |
| Just ignored               | See Copy                                                                                          | none                                    | idle        |
| Stopped ignoring           | See Copy                                                                                          | none                                    | idle        |
| Just deleted               | "Done. {name} is deleted."                                                                        | none                                    | idle        |
| In a form                  | See Copy                                                                                          | none                                    | head tilt   |

"Ignore" in the bubble is a plain secondary button, never filled with lamp.

In a form the box takes the color picked in the form. The "Read folder" step is bare
wood.

## States

| State                        | What shows                                                                                                                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loading                      | Page title, 3 blank rows. The hole is dark and the bubble is hidden. Buttons are disabled.                                                                                                                     |
| New install, no sessions     | No list. Pellet greets, with "Add your first project". "Ignored folders" still shows, if any.                                                                                                                  |
| New install, with sessions   | The folders list. Pellet greets and talks about the first folder. There is no assign list, because there is no project.                                                                                        |
| All quiet                    | Clients, projects and any ignored folders. "Folders without a project" is hidden. Pellet's eyes are closed.                                                                                                    |
| No ignored folders           | The "Ignored folders" section is hidden.                                                                                                                                                                       |
| Ignore or stop fails         | The row stays. The message shows in its section.                                                                                                                                                               |
| Client without projects      | "No projects yet" in the client row.                                                                                                                                                                           |
| Client without organization  | "No Azure DevOps organization". Not a token problem.                                                                                                                                                           |
| Project without folders      | A normal row under its client, with "No folders. Nothing is counted here." Dark hole, "Edit" button. It is not in Pellet's queue: he talks about it only when the row is clicked. It stays in the assign list. |
| Folder without a connection  | "AI use only" after the path.                                                                                                                                                                                  |
| Deleting                     | The delete button is disabled and says "Deleting..."                                                                                                                                                           |
| Delete fails                 | The form stays. The message shows above the buttons. If the keyring is not available, the client is not deleted.                                                                                               |
| Token saved, not yet checked | No mark on the row. The form says "Saved, not checked yet."                                                                                                                                                    |
| Token refused or missing     | Lit small box, and the words in the client row.                                                                                                                                                                |
| Reading a folder             | "Read folder" is disabled and says "Reading..."                                                                                                                                                                |
| Saving                       | "Save" is disabled and says "Saving..."                                                                                                                                                                        |
| Save fails                   | The form stays with what was typed. The message shows above the buttons.                                                                                                                                       |
| Config file invalid (409)    | The same, with the daemon's message, which names the file and the problem.                                                                                                                                     |
| Keyring not available        | The same. Nothing is saved, and the token is never written elsewhere.                                                                                                                                          |
| Daemon unreachable           | Banner above the title. Last data stays. Actions are disabled.                                                                                                                                                 |
| Folders request fails        | The message shows in that section. Pellet must not say "Everything is set up".                                                                                                                                 |

### Validation

| Field                      | Rule                                                                                          | Message                                                |
| -------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Folder, "Read folder" step | Exists, or is in the folders list                                                             | "I can't find that folder."                            |
| Folder                     | A field that is shown is not empty, and not in another project or twice in this one           | "Add a folder." / "{project} already has this folder." |
| Folder count               | A new project needs one. A saved project may have none.                                       | "Add a folder."                                        |
| Project name, client name  | Not empty                                                                                     | "Enter a name."                                        |
| Client                     | Chosen                                                                                        | "Choose a client."                                     |
| Repository                 | `<project>/<repository>` when a connection is chosen                                          | "Enter the repository as project/repository."          |
| Organization               | A saved organization cannot be emptied. A new empty one is dropped, unless a token was typed. | "Enter the organization name."                         |
| Ticket pattern             | Empty, or compiles as a JavaScript regular expression                                         | "This pattern is not valid."                           |
| Minutes                    | A number above 0. Decimals allowed, because a hand edit may give 90 seconds.                  | "Enter a number above 0."                              |

- Fields are checked on submit. The pattern preview updates while typing.
- A closed disclosure opens when a field inside it is invalid.
- A folder that was saved earlier and no longer exists on disk does not block "Save".
  Its old sessions still belong to the project.
- A refused token does not block "Save". The check may fail without a network.

## Interactions

- **Add project:** opens the "Read folder" step. The folder field suggests the folders
  without a project. A browser cannot pick a full path, so it is a text field.
- **Set up project** and **Read folder:** read the git remote and open a filled form.
  Known organization: its client and connection are chosen. Unknown organization: "New
  client" with the organization filled in and the first unused color. Other host or no
  remote: the client is not chosen, and the folder is "AI use only".
- **Assign:** native select, projects grouped by client. A choice calls
  `POST /api/assign` at once. The daemon fills in the connection and repository from the
  git remote, and Holk checks pull requests there. When it cannot, the folder is still
  assigned, the row says "AI use only", and the bubble gives the reason:

  | Reason                                                               | Way to get pull request news                                    | Bubble action  |
  | -------------------------------------------------------------------- | --------------------------------------------------------------- | -------------- |
  | No git remote, or the folder cannot be read                          | None                                                            | "Edit project" |
  | Remote is not Azure DevOps                                           | None                                                            | "Edit project" |
  | The client does not have the organization (new, or another client's) | Add it to the client, then choose it under "Pull requests from" | "Edit client"  |

  A missing or refused token does not stop the fill-in. It shows as a token problem.
- **Ignore:** on each folder without a project. It calls `POST /api/ignore` at once, with
  no confirm, because it can be undone. The folder moves to "Ignored folders". From a row,
  focus goes to the next folder row's first button, or to "Add project". From the bubble,
  it goes to "Next", or to "Add project" if there is none.
- **Stop ignoring:** calls `POST /api/ignore` with the stored path. The row leaves the
  list, and the folder's sessions count again. It shows under "Folders without a project"
  if it has no project and a session in the last 30 days. Focus goes to the next ignored
  row's button, or to "Add project".
- **Remove** (in the project form): on every folder, also the last one, so a saved
  project can become empty. It takes effect on "Save". A folder with a session in the
  last 30 days is then listed under "Folders without a project" again. Its past
  sessions no longer count for this project, and the form says so. This corrects a wrong
  Assign. Removing and adding is also how a folder moves to another project.
- **Delete project / Delete client:** only when the saved one is empty. A native confirm
  dialog asks first. There is no undo, because a removed token cannot be brought back.
  The list then shows. Focus goes to the client row after a project, and to "Add
  project" after a client. Cancel in the dialog leaves focus on the delete button.
  Deleting a client removes its connections and their tokens from the keyring.
  Connections never share a token.
- **Change client** of a project: a connection that the new client does not have becomes
  "AI use only". A line under the client field says so.
- **New client** in the client list: shows the client fields inside the project form.
- **Token:** the field is always empty. Empty on "Save" keeps the stored token. Text
  replaces it.
- **Paste a new token:** opens the client form with focus in that token field.
- **Color:** a radio group. A color set by hand in the config file shows as "Current
  color" and is kept.
- **Ticket preview:** up to 3 real branches of this client or project, with the ticket
  found. A project with an empty pattern uses the client's. The browser runs this, so a
  very slow pattern can freeze the tab.
- **Save:** returns to the list, with the saved row in the bubble and in focus.
- **Cancel:** drops the changes without a question. The browser Back button does the
  same, so the form has its own address (`#...`).
- **Show Pellet:** saves at once.
- **Refresh:** the list is read on open, after each change and when the tab is shown
  again. A token state may change while the page is open, so clients are also read every
  2 seconds. A form is never redrawn by a read.

## Copy

| Where                                | Text                                                                                                                                                                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page title                           | "Clients & projects"                                                                                                                                                                                                   |
| Section titles                       | "Folders without a project", "Ignored folders"                                                                                                                                                                         |
| Buttons                              | "Add project", "Add your first project", "Set up project", "Edit", "Paste a new token", "Read folder", "Save", "Cancel", "Next", "Add another folder", "Add another organization", "Remove", "Ignore", "Stop ignoring" |
| Assign list, first choice            | "Assign to project"                                                                                                                                                                                                    |
| Form titles                          | "Add project", "Edit {name}"                                                                                                                                                                                           |
| Labels                               | "Folder", "Project name", "Client", "Client name", "Pull requests from", "Repository", "Color", "Ticket pattern", "Azure DevOps organization", "Access token", "Check pull requests every (minutes)", "Show Pellet"    |
| Choices                              | "Choose a client", "New client", "AI use only", "Same as client", "Current color"                                                                                                                                      |
| Token status                         | "Saved in your keyring." / "Needed to read pull requests." / "Azure DevOps refused the saved token." / "Saved, not checked yet."                                                                                       |
| Keyring note                         | "Tokens go to your system keyring, never to a file."                                                                                                                                                                   |
| Client changed                       | "Pull request source was reset. Choose it again for each folder."                                                                                                                                                      |
| Row, token                           | "Token refused. No pull request news from {organization}." / "Token missing. ..."                                                                                                                                      |
| Ticket preview, none                 | "No ticket" / "No branches to test it on yet."                                                                                                                                                                         |
| Greeting, no sessions                | "Hi, I'm Pellet. Pick a folder, and I'll read the project from its git remote."                                                                                                                                        |
| Greeting, with sessions              | "Hi, I'm Pellet. " before the folder text                                                                                                                                                                              |
| Form, read step                      | "Which folder is it? I'll read the rest from its git remote."                                                                                                                                                          |
| Form, known organization             | "This is {directory} from the {organization} organization. That's {client}, so I filled in the rest."                                                                                                                  |
| Form, unknown organization           | "I haven't seen the {organization} organization before, so I set up a new client. It needs a token before I can read pull requests."                                                                                   |
| Form, other host                     | "This one is on {host}. I can only read pull requests from Azure DevOps, but I can count your AI use. Which client is it for?"                                                                                         |
| Form, no remote                      | "This folder has no git remote, so there are no pull requests to read. I can still count your AI use. Which client is it for?"                                                                                         |
| Form, edit                           | "You're changing {name}. Changes here count for old sessions too."                                                                                                                                                     |
| Form, token                          | "Paste a new token for {client}. It goes straight to your system keyring."                                                                                                                                             |
| Saved                                | "Saved. {name} is up to date."                                                                                                                                                                                         |
| Added                                | "Done. {project} belongs to {client}. " then "I'll check its pull requests every {m} minutes." or "I'll count your AI use there."                                                                                      |
| Assigned, with pull requests         | "Done. {directory} now belongs to {project}. I'll check its pull requests every {m} minutes."                                                                                                                          |
| Assigned, no remote                  | "Done. {directory} now belongs to {project}. I found no git remote, so I only count your AI use there."                                                                                                                |
| Assigned, other host                 | "Done. {directory} now belongs to {project}. It is on {host}, and I can only read pull requests from Azure DevOps. I'll count your AI use."                                                                            |
| Assigned, organization not on client | "Done. {directory} now belongs to {project}. {client} has no {organization} organization, so I only count your AI use. Add it to the client, then choose it on the project."                                           |
| Folder removed, in the form          | "Past sessions in removed folders will no longer count for {project}."                                                                                                                                                 |
| Ignored                              | "Done. I no longer show or count {directory}. You can undo this under Ignored folders."                                                                                                                                |
| Stopped ignoring                     | "Done. I count {path} again."                                                                                                                                                                                          |
| Ignore failed                        | "Could not ignore: {error}" / "Could not stop ignoring: {error}"                                                                                                                                                       |
| Delete buttons                       | "Delete project", "Delete client"                                                                                                                                                                                      |
| Not empty                            | "To delete this project, remove its folders and save." / "To delete this client, delete its projects first."                                                                                                           |
| Confirm project                      | "Delete {project}? This cannot be undone."                                                                                                                                                                             |
| Confirm client                       | "Delete {client}? Its Azure DevOps connections ({organizations}) and their saved tokens are removed from your keyring. The tokens still work in Azure DevOps until you revoke them there. This cannot be undone."      |
| Confirm client, no connection        | "Delete {client}? This cannot be undone."                                                                                                                                                                              |
| Delete failed                        | "Could not delete: {error}"                                                                                                                                                                                            |
| Save failed                          | "Could not save: {error}"                                                                                                                                                                                              |
| Assign failed                        | "Could not assign: {error}"                                                                                                                                                                                            |
| Daemon unreachable                   | "Cannot reach Holk. Check that `holk start` runs."                                                                                                                                                                     |

Singular forms apply when a count is 1. The text is the same with the owl on or off,
except that the greeting drops "Hi, I'm Pellet."

## Accessibility

- Contrast as on the dashboard. Client colors are chosen by the user, so no text sits on
  them. A lit hole on the ochre box is unverified.
- State has words: "Token refused", "Token missing", "AI use only". The lit hole is
  never the only sign.
- Each color radio has a name for screen readers and as a tooltip. The selected one has
  a frame and a check mark.
- Row buttons name their row for screen readers, for example "Edit Meter portal". So do
  "Remove", the assign list, "Ignore" and "Stop ignoring" (with the path).
- Token status is visible text linked to the field, not a placeholder. Each
  organization is a group with its name.
- Errors are linked to their field, and the first invalid field gets focus. Save and
  assign errors are announced.
- Focus order: header, bubble actions, list or form. A form puts focus in its first
  field. "Cancel" and "Save" return focus to the row. "Add another folder" and "Add
  another organization" focus the new field. "Remove" focuses "Add another folder".
  After Assign, focus goes to the project row.
- Only the bubble text is a live region. The page title is the `h1`.
- `prefers-reduced-motion`: no sway, no pose motion, no smooth scrolling.

## Changes from the prototype

| Prototype                                                           | This spec                             | Why                                                                                           |
| ------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------- |
| Folders without a project light the hole                            | Only token problems do                | Old or unwanted folders would keep the box lit for good, and "all quiet" would not be reached |
| Actions only in the bubble                                          | Also on the rows                      | Off screen on a narrow window, and before the row in focus order                              |
| "Add client" button                                                 | Removed                               | SPEC 10 starts from a path. "New client" is in the project form                               |
| No "Remove" when a project has one folder                           | "Remove" on every folder              | Otherwise a single wrong folder has no way out, except to type another path over it           |
| Token status in the placeholder                                     | Text under the field                  | It vanishes on typing                                                                         |
| Selected color lights the hole                                      | Frame and check mark                  | Lamp means "needs you"                                                                        |
| Empty organization field removes the connection                     | Not allowed once saved                | It removes pull request news without a word                                                   |
| New install without folders says "Everything is set up: 0 projects" | Greeting                              | A bug                                                                                         |
| No mascot setting                                                   | "Show Pellet" at the foot             | The brief asks for it, and it has no other place                                              |
| No delete                                                           | Delete for an empty project or client | Decided by the user                                                                           |
| No ignored folders                                                  | "Ignore" and an ignored list          | Some sessions are not client work                                                             |

Not checked in the prototype: 390 px width, full keyboard use, reduced motion.

## Open questions

Decided by the user:

- SPEC additions are allowed for this page.
- Only token problems light the hole.
- Assigned folders get pull request news when the git remote allows it.
- Empty projects and empty clients can be deleted.
- One "Add project" button.
- "Show Pellet" is on this page.
- No notification rules or pause here.
- Removing a folder makes its past sessions, cost and tickets "Unassigned", or moves them
  to a project that has a parent folder. Adding the folder again brings them back. There
  is no archive in version 1.
- A single organization cannot be removed from a client in version 1.

Open: none.
