import type { NewsItem, Session } from "./api.js";
import {
  assignList,
  bubbleRow,
  type Dash,
  isNews,
  nextRow,
  paint,
  queue,
  type Row,
  safeUrl,
  title,
} from "./dashboard-model.js";
import { formatDuration } from "./format.js";
import { baseName, type Html, html, ignoreButton, plural } from "./html.js";
import { emptySay } from "./say.js";
import type { Say } from "./screen.js";

function words(row: Session, name: string, now: number): string {
  // Not formatSince: its "now" would read "ended now ago".
  const time = formatDuration(now - row.lastTime);
  if (row.state === "waiting") {
    // The row's time reads "now" here, so no "0 min".
    if (now - row.lastTime < 60_000)
      return row.projectId
        ? `${name} is waiting for you.`
        : `${name} is waiting. Which project is it?`;
    return row.projectId
      ? `${name} has waited for you for ${time}.`
      : `${name} has waited ${time}. Which project is it?`;
  }
  if (row.state === "running")
    return `${name} is working. Nothing for you to do.`;
  if (row.state === "idle") return `${name} has been idle for ${time}.`;
  if (row.state === "ended") return `${name} ended ${time} ago.`;
  return `The state of ${name} is unknown.`;
}

const off = (online: boolean) => !online && html` disabled`;

function action(row: Session, { config, copy, online }: Dash): Html {
  if (!row.path) return html``;
  if (!row.projectId)
    return config
      ? html`${assignList(config, row.path, !online)}${ignoreButton(row.path, true, !online)}`
      : html``;
  const note =
    copy === "copied"
      ? "Copied"
      : copy === "failed" && "Could not copy the path.";
  return html`<button type="button" class="button" data-act="copy"${off(online)}>Copy path</button>${note && html`<span>${note}</span>`}`;
}

const DID: Partial<Record<NewsItem["kind"], string>> = {
  "pr.comment": "commented on",
  "pr.reply": "replied to you on",
  "pr.mention": "mentioned you in",
};

function news(item: NewsItem): string {
  if (item.kind === "pr.review_requested")
    return `${item.author} wants your review of “${item.title}”.`;
  // A vote's words are the vote itself.
  return `${item.author} ${item.vote ?? DID[item.kind]} “${item.title}”.`;
}

function newsActions(item: NewsItem, online: boolean): Html {
  const url = safeUrl(item.url);
  const read = !item.read && html` data-read="${item.id}"`;
  return html`${url && html`<a class="button" href="${url}" target="_blank" rel="noopener noreferrer"${read}>Open pull request</a>`}${!item.read && html`<button type="button" class="button plain" data-act="read"${read}${off(online)}>Mark read</button>`}`;
}

function next(row: Row, rows: Row[], online: boolean): Html | false {
  const to = nextRow(rows, row.id);
  const at = rows.findIndex((r) => r.id === row.id);
  return (
    to !== null &&
    html`<button type="button" class="button plain" data-pick="${to.id}"${off(online)}>Next${at < 0 ? "" : ` ${at + 1} of ${rows.length}`}</button>`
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
function rest({ config, sessions, sessionsError, newsError }: Dash): Say {
  if (!config || !sessions || sessionsError || newsError) return emptySay();
  const n = sessions.filter((s) => s.state === "running").length;
  return {
    ...emptySay(),
    words: `Nothing needs you. ${plural(n, "session")} ${n === 1 ? "is" : "are"} working.`,
    pose: "asleep",
  };
}

function about(dash: Dash): Say {
  const { config, now, done, online } = dash;
  const rows = queue(dash);
  const count = rows.length;
  if (done && "ignored" in done)
    return {
      ...emptySay(),
      words: `Done. I no longer show or count ${baseName(done.directory)}. You can undo this on Clients & projects.`,
      pose: count ? "calm" : "asleep",
      count,
      actions: html`${
        rows[0] &&
        html`<button type="button" class="button plain" data-pick="${rows[0].id}"${off(online)}>Next</button>`
      }`,
    };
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
  const shared = { color: paint(row, config), count };
  const more = next(row, rows, online);
  if (isNews(row))
    return {
      ...shared,
      words: news(row),
      pose: row.vote === "approved" ? "happy" : row.read ? "calm" : "tilt",
      actions: html`${newsActions(row, online)}${more}`,
    };
  return {
    ...shared,
    words: words(row, title(row, config), now),
    pose: row.state === "waiting" ? "tilt" : "calm",
    actions: html`${action(row, dash)}${more}`,
  };
}

/** What Pellet says on the dashboard. */
export function dashboardSay(dash: Dash): Say {
  const say = about(dash);
  return dash.online ? say : { ...say, pose: "calm" };
}
