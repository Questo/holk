import type { Config, NewsItem, Session } from "./api.js";
import {
  bubbleRow,
  type Dash,
  isNews,
  paint,
  queue,
  type Row,
  safeUrl,
  title,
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

const KIND_WORDS: Partial<Record<NewsItem["kind"], string>> = {
  "pr.review_requested": "Review requested",
  "pr.comment": "Comment on your PR",
  "pr.reply": "Reply to you",
  "pr.mention": "Mention",
};

const kindWord = (n: NewsItem): string => {
  if (n.vote) return n.vote === "approved" ? "Approved" : "Changes rejected";
  return KIND_WORDS[n.kind] ?? "Pull request";
};

function newsRow(
  n: NewsItem,
  config: Config | null,
  now: number,
  current: boolean,
): Html {
  const client = config?.clients.find((c) => c.id === n.clientId);
  const url = safeUrl(n.url);
  const link = url
    ? html`<a href="${url}" target="_blank" rel="noopener noreferrer"${!n.read && html` data-read="${n.id}"`}>${n.title}</a>`
    : n.title;
  return html`<li class="need" data-row="${n.id}"${current ? html` aria-current="true"` : ""}>${nestBox(paint(n, config), !n.read)}<div><p><button type="button" class="name" data-pick="${n.id}">${title(n, config)}</button> <span class="soft">${client?.name ?? "Unassigned"}</span></p><p><span>${kindWord(n)}</span> ${n.read ? link : html`<b>${link}</b> <span class="sr">unread</span>`}</p><p class="soft">${n.author}</p></div><time class="side">${formatSince(n.time, now)}</time></li>`;
}

/** The headline and the "Needs you" list. */
export function needsView(dash: Dash): Html {
  const { config, sessions, now } = dash;
  const failed =
    dash.sessionsError && `Could not load sessions: ${dash.sessionsError}`;
  const newsFailed =
    dash.newsError && `Could not load pull request news: ${dash.newsError}`;
  if (!config || !sessions) {
    const late = newsFailed && html`<p>${newsFailed}</p>`;
    if (failed) return html`<h1 tabindex="-1">${failed}</h1>${late}`;
    return html`<h1 tabindex="-1">Looking...</h1>${late}<ul class="rows" aria-hidden="true">${[1, 2, 3].map(() => html`<li class="blank"></li>`)}</ul>`;
  }
  // `queue` is the waiting sessions, then the unread items.
  const list = queue(dash);
  const read = dash.news.filter((n) => n.read).sort((a, b) => b.time - a.time);
  const current = bubbleRow(dash)?.id;
  const row = (r: Row) =>
    isNews(r)
      ? newsRow(r, config, now, r.id === current)
      : needRow(r, config, now, r.id === current);
  const fresh = config.projects.length === 0;
  const broken = failed || newsFailed;
  const headline = fresh
    ? "No projects yet"
    : list.length
      ? `${plural(list.length, "thing")} ${list.length === 1 ? "needs" : "need"} you`
      : broken || "All quiet";
  const note = fresh
    ? html`<p class="soft">Your AI sessions and pull request news show up here after you add a project.</p><p><a class="link" href="clients.html#add">Add your first project</a></p>`
    : !list.length &&
      !broken &&
      html`<p class="soft">No session waits and no pull request item is unread.</p>`;
  const problems = [
    failed,
    newsFailed,
    dash.failedRepos.length > 0 &&
      `Could not read pull requests from ${dash.failedRepos.join(", ")}.`,
  ].map((p) => p && p !== headline && html`<p>${p}</p>`);
  const earlier =
    read.length > 0 &&
    html`<details data-key="earlier"><summary>Earlier news (${read.length})</summary><ul class="rows">${read.map(row)}</ul></details>`;
  return html`<h1 tabindex="-1">${headline}</h1>${problems}${note}<ul class="rows">${list.map(row)}</ul>${earlier}`;
}
