import type { Config } from "./config.js";
import type { Logger } from "./log.js";
import { newsItems } from "./news.js";
import type { Store } from "./store.js";

/** By kind, the title after the project name and the body (SPEC 9). */
const TEXT: Record<
  string,
  [string, (author: string, title: string) => string]
> = {
  "pr.review_requested": [
    "Review requested",
    (a, t) => `${a} wants your review of “${t}”.`,
  ],
  "pr.comment": ["Comment on your PR", (a, t) => `${a} commented on “${t}”.`],
  "pr.reply": ["Reply to you", (a, t) => `${a} replied to you on “${t}”.`],
  "pr.mention": ["Mention", (a, t) => `${a} mentioned you in “${t}”.`],
};

export type Notify = (m: {
  title: string;
  body: string;
  url: string;
  id?: string;
}) => void;

/** Notifies for the newly stored events `ids` of one poll. Never throws. */
export function notifyNew(
  ids: string[],
  o: {
    store: Pick<Store, "news">;
    config: Config;
    /** The dashboard, for a summary. */
    url: string;
    notify: Notify;
    log: Logger;
  },
): void {
  if (!ids.length) return;
  // Not the error text: it can hold the title or the author.
  const warn = () => o.log.warn("notification failed");
  const send = (m: Parameters<Notify>[0]) => {
    try {
      o.notify(m);
    } catch {
      warn();
    }
  };
  try {
    const stored = new Set(ids);
    const items = newsItems(o.store, o.config, Date.now()).filter(
      (i) => stored.has(i.id) && !i.read && Object.hasOwn(TEXT, i.kind),
    );
    const name = (projectId: string) =>
      o.config.projects.find((p) => p.id === projectId)?.name;
    const [first] = items;
    if (first && items.length > 3) {
      send({
        title: `${name(first.projectId)}: ${items.length} pull request items`,
        body: "Open the dashboard to see them.",
        url: o.url,
      });
      return;
    }
    for (const { id, kind, projectId, author, title, url } of items) {
      const [head, body] = TEXT[kind] as (typeof TEXT)[string];
      send({
        title: `${name(projectId)}: ${head}`,
        body: body(author, title),
        url,
        id,
      });
    }
  } catch {
    warn();
  }
}
