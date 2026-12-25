# Dashboard

## Status

draft

## Goal

"What needs me now?" The same page then shows, below or beside the answer, what else is
running and what it has cost.

The design is one work list with a usage column. Beside it hangs a large nesting box
with Pellet, the owl, who talks about one row at a time and offers its action. It is not
a set of equal panels.

[`prototypes/pellet.html`](prototypes/pellet.html) shows the look. Where it differs from
this text, this text wins.

## Data

| Item                                                                                 | Source                                                                    |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Session state (working, idle, waiting, ended, unknown)                               | [SPEC 5, Web API](../SPEC.md#web-api), `/api/sessions` `state`            |
| Session directory, branch, ticket                                                    | Web API, `path`, `branch`, `ticket`                                       |
| Session client and project                                                           | Web API, `clientId`, `projectId` (ids only, names from `GET /api/config`) |
| Last activity                                                                        | Web API, `lastTime`                                                       |
| Session tokens and estimated cost, last 24 hours                                     | Web API, session totals                                                   |
| Usage: tokens (in, out, cache write, cache read), cost, unpriced models, active time | Web API, `/api/usage`                                                     |
| Assign action                                                                        | Web API, `POST /api/assign`                                               |
| Ignore action                                                                        | Web API, `POST /api/ignore`; [SPEC 7](../SPEC.md#7-ai-usage-tracking)     |
| Client names and colors, project names and colors, project list                      | [SPEC 10](../SPEC.md#10-configuration), Web API, `GET /api/config`        |
| Mascot on or off                                                                     | SPEC 10, `mascot`, `GET /api/config`                                      |
| Pull request items: kind, title, author, URL, time, repo                             | Web API, `GET /api/news`                                                  |
| Read and unread                                                                      | Web API, `GET /api/news` `read`, `POST /api/read`                         |
| Provider poll failed                                                                 | Web API, `GET /api/news` `failedRepos`                                    |

Not used: "last looked" and hushing the owl. Read state answers "what changed", and
the `mascot` setting turns the owl off.

## Layout

### Wide window (over 1240 px)

```
+--------------------+----------------------------------------+------------------+
|         |          | h(o)lk Dashboard Trends Clients & proj.|                  |
|       __|__        |                                        |                  |
|    __/     \__     | 7 things need you                      | USAGE            |
|   /  .-----.  \    | [!] csv-cleanup  Unassigned     19 min | [Today] 7 d 30 d |
|   | (  OWL  ) |    |     Waiting  main                      | $58.20           |
|   |  '-----'  |    |     ~/sandbox/csv-cleanup              | estimated, 52M   |
|   |   =====   |    | [!] Customs API  Havneby Port    8 min |                  |
|   '-----------'    |     Review requested  Drop v1 ... Signe|       time  cost |
|         ^          | > Earlier news (4)                     | + Vinter. 3h10 $31|
|  .--------------.  |                                        | + Havneby 2h05 $14|
|  | csv-cleanup  |  | Sessions   5 working, 4 idle           | + Kornh.  0h40 $6 |
|  | has waited   |  | [:] Meter portal  Working  NET-1856 now| + Unass.  0h10 $1 |
|  | 19 minutes...|  | [:] Web shop      Working  KH-77    now|                  |
|  | [Assign]     |  | [ ] Berth planner Idle     HAV-220  24m|                  |
|  | [Ignore]     |  |                                        |                  |
|  | [Next 1 of 7]|  | > Ended in the last 24 hours (2)       |                  |
|  '--------------'  |                                        |                  |
+--------------------+----------------------------------------+------------------+
```

The square brackets at the left of a row are its small nesting box. The large box and
the bubble stay in view when the page scrolls.

From 861 to 1240 px, Usage moves below Sessions. The nesting box stays at the left.

### Narrow window (860 px and down)

```
+--------------------------------------+
| h(o)lk Dashboard Trends Clients&proj.|
|  /^^^\   csv-cleanup has waited      |
|  |OWL| < 19 minutes. Which project?  |
|  '---'   [Assign] [Ignore]           |
|          [Next 1 of 7]               |
| 7 things need you                    |
| [!] csv-cleanup  Unassigned   19 min |
|     Waiting  main                    |
| > Earlier news (4)                   |
| Sessions  5 working, 4 idle          |
| [:] Meter portal   Working       now |
| > Ended in the last 24 hours (2)     |
| Usage  [Today] 7 days 30 days        |
| $58.20   estimated, 52M tokens       |
+--------------------------------------+
```

### Layout choices

- A large owl at the left with one row and its action: the most urgent thing can be handled without scanning.
- The nesting box has its own column: it never covers or moves the list.
- One "Needs you" list for waiting sessions and pull request items: the user checks one place, not two.
- Waiting sessions first, longest wait on top: an agent is blocked until the user acts.
- Pull request items after them, newest first: news has no blocked process behind it.
- A waiting session appears only in "Needs you": no row is shown twice.
- Other sessions are one-line rows, working before idle: 10 or more fit without scrolling far.
- Session rows sort by project, then directory, not by last activity: rows must not jump every 2 seconds.
- Usage in a side column: it is a glance, not a task, but it must be visible without navigation.
- Client, project and ticket open in place in the usage table: the levels need no extra view.
- Narrow order is Needs you, Sessions, Usage: most urgent first.
- No client filter: the box color and name are enough to scan, and a hidden client could hide a waiting session.

### Theme

The page is the nesting box. Its parts carry meaning, they are not decoration.

- **Paint.** The large box takes the client color of the row Pellet talks about. Each
  row has a small box in its own client color. Unassigned is bare wood.
- **Hole.** Lamp light in the hole means "needs you", in the large box and in the rows.
- **Wordmark.** The "o" in the logo is the hole, always lit.

Text never sits on the paint. When the mascot is off, the count sits in the hole. The
page around the box is quiet: a cool grey, thin rules, no cards.

Color values and rules are in the [design system](design-system.md).

Lamp also fills the main button in the bubble. In dark mode the paint is slightly
dimmed, and each box and its roof have a thin outline in the muted text color. The bubble
has stepped corners in 4 px squares, like the sprite.

All text uses Familjen Grotesk, served locally (OFL, the file is in `prototypes/fonts/`),
with tabular figures.

The small box differs by what is in the hole, and always has a word beside it:

| Hole       | Word                                     |
| ---------- | ---------------------------------------- |
| lit        | "Waiting", or the kind of an unread item |
| two eyes   | "Working"                                |
| dark       | "Idle", or the kind of a read item       |
| boarded up | "Ended"                                  |
| dashed rim | "Unknown" (not in the prototype)         |

### Owl

- One place: in the hole of the large box, about 230 px (200 px from 861 to 1240 px,
  95 px in a narrow window). It never covers content and never pops up.
- The bubble is real text. Pellet says nothing that the rows do not show.
- The queue is the "Needs you" rows in list order. The bubble starts at the first, the
  most urgent. The row he talks about has the sheet background and a 4 px bar
  in the text color on its left edge.
- "Next" shows the following row and wraps to the first. It changes nothing else.
- Clicking any row, also a session that needs nothing, makes him talk about that row.
- A poll never swaps the row in the bubble while it is still on the page. When it
  leaves, the first in the queue shows. When the tab is shown again, the bubble returns
  to the first.
- When his row changes, the box sways once (0.9 s) and he changes pose. A new time in
  the same sentence does not count. Otherwise nothing moves.
- Mascot off: the box stays, and the hole shows the number of rows that need you. The
  bubble keeps its text and buttons and loses its tail.

| Row in the bubble               | Text                                                                                                         | Actions                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| Waiting session                 | "{project} has waited for you for {time}."                                                                   | "Copy path"                      |
| Waiting, unassigned             | "{directory} has waited {time}. Which project is it?"                                                        | Assign list, "Ignore"            |
| Just ignored                    | "Done. I no longer show or count {directory}. You can undo this on Clients & projects."                      | none                             |
| Just assigned                   | "Done. {directory} now belongs to {project}."                                                                | none                             |
| Just assigned, no pull requests | "Done. {directory} now belongs to {project}. I can't read pull requests there, so I only count your AI use." | none                             |
| Review requested                | "{author} wants your review of “{title}”."                                                                   | "Open pull request", "Mark read" |
| Other pull request              | "{author} {what they did} “{title}”."                                                                        | "Open pull request", "Mark read" |
| Working session                 | "{project} is working. Nothing for you to do."                                                               | "Copy path"                      |
| Idle session                    | "{project} has been idle for {time}."                                                                        | "Copy path"                      |
| Ended session                   | "{project} ended {time} ago."                                                                                | "Copy path"                      |
| Empty queue                     | "Nothing needs you. {n} sessions are working."                                                               | none                             |
| No projects                     | "Hi, I'm Pellet. Pick a folder, and I'll read the project from its git remote."                              | "Add your first project"         |

"Next" follows the actions when there is another row to show. A session that is
unassigned always gets the Assign list and "Ignore" instead of "Copy path". "Ignore" is a
plain secondary button, never filled with lamp. A read item has no
"Mark read".

| Pose        | When                                        |
| ----------- | ------------------------------------------- |
| head tilt   | the row needs you                           |
| happy hop   | an approval, or a session was just assigned |
| eyes closed | the queue is empty                          |
| idle        | anything else                               |

## States

| State                     | What shows                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loading                   | Headline "Looking..." Section titles with 3 blank rows. The hole is dark and the bubble is hidden. No spinner.                                                            |
| Updating (poll every 2 s) | Rows change in place. Focus, open sections and scroll stay.                                                                                                               |
| Nothing needs you         | Headline "All quiet". The hole is dark and the paint is bare wood. "Needs you" shows one line of text. Sessions and usage as normal.                                      |
| No sessions               | Line of text in "Sessions".                                                                                                                                               |
| No usage in range         | "No usage in this period." The range buttons stay.                                                                                                                        |
| New install, no projects  | Headline "No projects yet". Pellet greets and links to "Clients & projects". Sessions still show, as Unassigned. The Assign list is replaced by the link; "Ignore" stays. |
| Daemon unreachable        | Banner above the headline. Last data stays, with the time it was read. Actions are disabled. Owl is idle. Polling continues.                                              |
| One request fails         | The message shows in that section only. The headline must not say "All quiet", nor Pellet "Nothing needs you", if sessions or events failed.                              |
| Unassigned session        | Normal row. The name is the directory, with "Unassigned" beside it. The box is bare wood. No warning color.                                                               |
| Unassigned usage          | A row like a client row, last.                                                                                                                                            |
| No price                  | Cost shows "no price" when `cost` is `null`. With `unpricedModels` and a cost, the cost gets "+" and a text note lists the models.                                        |
| No ticket                 | "No ticket".                                                                                                                                                              |

## Interactions

- **Pull request title:** link to the URL, opens in a new tab, marks the item read.
- **Mark read:** marks one item read. It moves to "Earlier news", and the bubble shows
  the next row in the queue.
- **Waiting session:** the user goes to their terminal. "Copy path" in the bubble copies
  the session directory and shows "Copied".
- **Row:** clicking it, or its name with the keyboard, shows it in the bubble. Rows have
  no buttons of their own. "Open pull request" is a link, as the title is.
- **Assign:** a native select with projects grouped by client. A choice calls
  `POST /api/assign` at once. Holk fills in the pull request connection from the git
  remote when it can ([Clients & projects](clients.md#interactions) lists when it
  cannot). A wrong choice is corrected on "Clients & projects".
- **Ignore:** a plain secondary button (never lamp-filled, also in the bubble) after the
  Assign list, only for a directory with no project. It
  calls `POST /api/ignore` at once, with no confirm, because it can be undone on
  [Clients & projects](clients.md#interactions). The directory's sessions and usage then
  leave the page. From the bubble, focus goes to "Next", or to the headline if there is
  none. From the usage list, it goes to the next directory's Assign list, else the
  "Unassigned" row, else the chosen range button.
- **Usage range:** Today (from local midnight), 7 days, 30 days. The browser remembers it.
- **Usage row:** client opens projects, project opens tickets. An open row shows the
  four token counts.
- **Unassigned usage row:** opens the directories with no project in the same range
  (from `/api/sessions`), each with the Assign list and "Ignore".
- **Active time:** each level comes from its own `groupBy` request. Never add rows up:
  time overlaps ([SPEC 7](../SPEC.md#7-ai-usage-tracking)). Tokens and cost may be
  added for the total. The total shows no active time.
- **Tab title:** `(n) Holk`, where n is the rows in "Needs you" that are waiting or
  unread. No number when n is 0.
- **Keyboard:** Tab, Enter and Space on native links, buttons and disclosures. No custom
  shortcuts.

## Copy

| Where                     | Text                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------------- |
| Headline                  | "{n} things need you"                                                                               |
| Headline, none            | "All quiet"                                                                                         |
| Headline, no projects     | "No projects yet"                                                                                   |
| Headline, loading         | "Looking..."                                                                                        |
| Section titles            | "Sessions", "Usage" (the headline is the title of "Needs you")                                      |
| Disclosures               | "Earlier news ({n})", "Ended in the last 24 hours ({n})"                                            |
| Item kinds                | "Review requested", "Comment on your PR", "Reply to you", "Mention", "Approved", "Changes rejected" |
| Buttons                   | "Mark read", "Copy path", "Open pull request", "Next", "Ignore"                                     |
| Assign list, first choice | "Assign to project"                                                                                 |
| Bubble position           | "{i} of {n}"                                                                                        |
| Copy path, done / failed  | "Copied" / "Could not copy the path."                                                               |
| Cost label                | "estimated"                                                                                         |
| Session totals note       | "Tokens and cost: last 24 hours"                                                                    |
| Needs you, empty          | "No session waits and no pull request item is unread."                                              |
| Sessions, empty           | "No sessions in the last 24 hours."                                                                 |
| Usage, empty              | "No usage in this period."                                                                          |
| New install, text         | "Your AI sessions and pull request news show up here after you add a project."                      |
| New install, link         | "Add your first project"                                                                            |
| Daemon unreachable        | "Cannot reach Holk. Showing data from {time}. Check that `holk start` runs."                        |
| Poll failed               | "Could not read pull requests from {repos}."                                                        |
| Mark read failed          | "Could not mark as read: {error}"                                                                   |
| What they did             | "commented on", "replied to you on", "mentioned you in", "approved", "rejected"                     |
| Section failed            | "Could not load {section}: {error}"                                                                 |
| Assign failed             | "Could not assign: {error}"                                                                         |
| Ignore failed             | "Could not ignore: {error}"                                                                         |

Singular forms apply when a count is 1. The text is the same with the owl on or off.

A session that has waited under a minute names no time: "{project} is waiting for you."
or, unassigned, "{directory} is waiting. Which project is it?"

## Accessibility

- Text contrast 4.5:1 or more, marks and borders 3:1 or more, in both modes. A mark may
  be lower if text beside it says the same ([design system](design-system.md#rules)). The text
  tokens pass on page and sheet. The lowest is 5.5:1. Text on lamp is dark.
- Client colors are chosen by the user. Never put text on them. The box always comes
  with the client name, or "Unassigned", in text. The roof, and the outline in dark
  mode, keep the shape of the small box readable in any color. The word beside it gives
  the state.
- State has a shape and a word. Unread also has bold title text and the screen-reader
  text "unread".
- "Next" keeps focus, and the new bubble text is announced politely. A poll does not
  move focus.
- "Ignore" names its directory for screen readers, for example "Ignore csv-cleanup".
- Focus order: header, bubble actions, Needs you, Sessions, Usage. It matches the DOM
  order in every width. Focus ring is 3 px in the text color.
- The headline is the `h1`. Only the bubble text is a live region, and a new time in the
  same sentence is not announced.
- The nesting box and owl are decorative (`aria-hidden`). With the mascot off, the
  number in the hole repeats the headline.
- `prefers-reduced-motion`: no sway and no pose change in motion. The pose switches at once.
- Mode follows the OS.

## Open questions

Decided by the user:

- The theme is the nesting box from `prototypes/pellet.html`.
- The owl is large and has an action button.
- History lives on a separate project page. It is out of scope here.
- Familjen Grotesk may be shipped.

Other gaps:

- The brief says the sprite sheet is a 4 x 4 grid with four poses.
  `prototypes/owl.png` (it may be shipped, see [ADR 0005](../adr/0005-system-tray.md)) is 6 x 5 with idle, head tilt, walk, hop and fly. Its background
  is transparent.
- The mascot is build step 7 and the dashboard step 6
  ([SPEC 13](../SPEC.md#13-build-order)). The layout works without the owl until then.
- Sessions have no name in the API. The row uses project and directory.
- The cost of polling `/api/usage` for 30 days every 2 seconds is unverified
  ([SPEC 14](../SPEC.md#14-facts)).
