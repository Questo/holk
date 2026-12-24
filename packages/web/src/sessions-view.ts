import type { Session } from "./api.js";
import { type Dash, title } from "./dashboard-model.js";
import { formatCost, formatSince, formatTokens } from "./format.js";
import { type Hole, type Html, html, nestBox } from "./html.js";

const ORDER = ["running", "idle", "unknown"];

const LOOK: Record<Exclude<Session["state"], "waiting">, [string, Hole]> = {
  running: ["Working", "eyes"],
  idle: ["Idle", "dark"],
  unknown: ["Unknown", "dashed"],
  ended: ["Ended", "boarded"],
};

function row(s: Session, { config, now, picked }: Dash): Html {
  const [word, hole] = LOOK[s.state as keyof typeof LOOK];
  const client = config?.clients.find((c) => c.id === s.clientId);
  const project = config?.projects.find((p) => p.id === s.projectId);
  const tokens = s.input + s.output + s.cacheWrite + s.cacheRead;
  return html`<li class="line" data-row="${s.id}"${s.id === picked ? html` aria-current="true"` : ""}>${nestBox(project?.color || client?.color || "", false, hole)}<span class="who"><button type="button" class="name" data-pick="${s.id}">${title(s, config)}</button> <span class="soft">${client?.name ?? "Unassigned"}</span></span><span>${word}</span><span class="ticket">${s.ticket ?? html`<span class="soft">No ticket</span>`}</span><span class="num">${formatTokens(tokens)}</span><span class="num">${formatCost(s)}</span><time>${formatSince(s.lastTime, now)}</time></li>`;
}

/** The "Sessions" panel. Waiting sessions are under "Needs you". */
export function sessionsView(dash: Dash): Html {
  const { sessions, sessionsError, config } = dash;
  const error =
    sessionsError !== "" &&
    html`<p>Could not load sessions: ${sessionsError}</p>`;
  if (!sessions?.length) {
    const blank = html`<li class="line blank" aria-hidden="true"></li>`;
    const body =
      error ||
      (sessions
        ? html`<p class="soft">No sessions in the last 24 hours.</p>`
        : html`<ul class="rows">${[blank, blank, blank]}</ul>`);
    return html`<h2>Sessions</h2>${body}`;
  }
  const sorted = [...sessions].sort(
    (a, b) =>
      title(a, config).localeCompare(title(b, config)) ||
      (a.path ?? "").localeCompare(b.path ?? ""),
  );
  const active = ORDER.flatMap((state) =>
    sorted.filter((s) => s.state === state),
  );
  const ended = sorted.filter((s) => s.state === "ended");
  const count = (state: Session["state"]) =>
    active.filter((s) => s.state === state).length;
  const list = (items: Session[]) =>
    html`<ul class="rows">${items.map((s) => row(s, dash))}</ul>`;
  return html`<h2>Sessions <small>${count("running")} working, ${count("idle")} idle</small></h2>${error}<p class="soft">Tokens and cost: last 24 hours</p>${list(active)}${ended.length > 0 && html`<details data-key="ended"><summary>Ended in the last 24 hours (${ended.length})</summary>${list(ended)}</details>`}`;
}
