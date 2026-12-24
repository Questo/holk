import type { Config, Session } from "./api.js";
import {
  assignList,
  bubbleRow,
  type Dash,
  title,
  waiting,
} from "./dashboard-model.js";
import { formatDuration } from "./format.js";
import { baseName, type Html, html, plural } from "./html.js";
import { emptySay } from "./say.js";
import type { Say } from "./screen.js";

function words(row: Session, name: string, now: number): string {
  // Not formatSince: its "now" would read "ended now ago".
  const time = formatDuration(now - row.lastTime);
  if (row.state === "waiting")
    return row.projectId
      ? `${name} has waited for you for ${time}.`
      : `${name} has waited ${time}. Which project is it?`;
  if (row.state === "running")
    return `${name} is working. Nothing for you to do.`;
  if (row.state === "idle") return `${name} has been idle for ${time}.`;
  if (row.state === "ended") return `${name} ended ${time} ago.`;
  return `The state of ${name} is unknown.`;
}

function paint(row: Session, config: Config | null): string {
  const project = config?.projects.find((p) => p.id === row.projectId);
  const clientId = project?.clientId ?? row.clientId;
  // "" means "same as client".
  return (
    project?.color ||
    config?.clients.find((c) => c.id === clientId)?.color ||
    ""
  );
}

const off = (online: boolean) => !online && html` disabled`;

function action(row: Session, { config, copy, online }: Dash): Html {
  if (!row.path) return html``;
  if (!row.projectId)
    return config ? assignList(config, row.path, !online) : html``;
  const note =
    copy === "copied"
      ? "Copied"
      : copy === "failed" && "Could not copy the path.";
  return html`<button type="button" class="button" data-act="copy"${off(online)}>Copy path</button>${note && html`<span>${note}</span>`}`;
}

function next(row: Session, queue: Session[], online: boolean): Html | false {
  const at = queue.findIndex((s) => s.id === row.id);
  const to = queue[(at + 1) % queue.length];
  return (
    to !== undefined &&
    to.id !== row.id &&
    html`<button type="button" class="button plain" data-pick="${to.id}"${off(online)}>Next${at < 0 ? "" : ` ${at + 1} of ${queue.length}`}</button>`
  );
}

const greeting = (count: number): Say => ({
  ...emptySay(),
  words:
    "Hi, I'm Pellet. Pick a folder, and I'll read the project from its git remote.",
  count,
  actions: html`<a class="button" href="clients.html#add">Add your first project</a>`,
});

/** No row to talk about. Silent when it does not know what the sessions are. */
function rest({ config, sessions, sessionsError }: Dash): Say {
  if (!config || !sessions || sessionsError) return emptySay();
  const n = sessions.filter((s) => s.state === "running").length;
  return {
    ...emptySay(),
    words: `Nothing needs you. ${plural(n, "session")} ${n === 1 ? "is" : "are"} working.`,
    pose: "asleep",
  };
}

function about(dash: Dash): Say {
  const { config, now, done, online } = dash;
  const queue = waiting(dash.sessions ?? []);
  const count = queue.length;
  if (done) {
    const picked = dash.sessions?.find((s) => s.id === dash.picked);
    const only = done.pulls
      ? ""
      : " I can't read pull requests there, so I only count your AI use.";
    return {
      ...emptySay(),
      words: `Done. ${baseName(done.directory)} now belongs to ${done.project}.${only}`,
      pose: "happy",
      color: picked ? paint(picked, config) : "",
      count,
    };
  }
  if (config && !config.projects.length) return greeting(count);
  const row = bubbleRow(dash);
  if (!row) return rest(dash);
  return {
    words: words(row, title(row, config), now),
    pose: row.state === "waiting" ? "tilt" : "calm",
    color: paint(row, config),
    count,
    actions: html`${action(row, dash)}${next(row, queue, online)}`,
  };
}

/** What Pellet says on the dashboard. */
export function dashboardSay(dash: Dash): Say {
  const say = about(dash);
  return dash.online ? say : { ...say, pose: "calm" };
}
