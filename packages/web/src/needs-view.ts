import type { Config, Session } from "./api.js";
import {
  bubbleRow,
  type Dash,
  paint,
  title,
  waiting,
} from "./dashboard-model.js";
import { formatSince } from "./format.js";
import { type Html, html, nestBox, plural } from "./html.js";

function needRow(
  s: Session,
  config: Config | null,
  now: number,
  current: boolean,
): Html {
  const client = config?.clients.find((c) => c.id === s.clientId);
  return html`<li class="need" data-row="${s.id}"${current ? html` aria-current="true"` : ""}>${nestBox(paint(s, config), true)}<div><p><button type="button" class="name" data-pick="${s.id}">${title(s, config)}</button> <span class="soft">${client?.name ?? "Unassigned"}</span></p><p><b>Waiting</b> <span>${s.branch}</span></p><p class="soft">${s.path}</p></div><time class="side">${formatSince(s.lastTime, now)}</time></li>`;
}

/** The headline and the "Needs you" list. */
export function needsView(dash: Dash): Html {
  const { config, sessions, now } = dash;
  const failed =
    dash.sessionsError && `Could not load sessions: ${dash.sessionsError}`;
  if (!config || !sessions) {
    if (failed) return html`<h1 tabindex="-1">${failed}</h1>`;
    return html`<h1 tabindex="-1">Looking...</h1><ul class="rows" aria-hidden="true">${[1, 2, 3].map(() => html`<li class="blank"></li>`)}</ul>`;
  }
  const list = waiting(sessions);
  const current = bubbleRow(dash)?.id;
  const fresh = config?.projects.length === 0;
  const headline = fresh
    ? "No projects yet"
    : list.length
      ? `${plural(list.length, "thing")} ${list.length === 1 ? "needs" : "need"} you`
      : failed || "All quiet";
  const note = fresh
    ? html`<p class="soft">Your AI sessions show up here after you add a project.</p><p><a class="link" href="clients.html#add">Add your first project</a></p>`
    : !list.length &&
      !failed &&
      html`<p class="soft">No session waits for you.</p>`;
  const error = failed && failed !== headline && html`<p>${failed}</p>`;
  return html`<h1 tabindex="-1">${headline}</h1>${error}${note}<ul class="rows">${list.map((s) => needRow(s, config, now, s.id === current))}</ul>`;
}
