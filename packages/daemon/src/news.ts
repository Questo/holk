import { type Config, isObj } from "./config.js";
import { BadFieldError } from "./save.js";
import type { Store } from "./store.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** `organization/project/repository` to its first project in config file order. */
function repoProjects({
  clients,
  projects,
}: Pick<Config, "clients" | "projects">) {
  const map = new Map<string, { clientId: string; projectId: string }>();
  for (const { id: projectId, clientId, paths } of projects) {
    const client = clients.find((c) => c.id === clientId);
    for (const { connectionId, repo } of paths ?? []) {
      const n = client?.connections?.find((n) => n.id === connectionId);
      if (!n || !repo) continue;
      const key = `${n.organization}/${repo}`;
      if (!map.has(key)) map.set(key, { clientId, projectId });
    }
  }
  return map;
}

/** The `id` of a POST /api/read body. */
export function parseRead(body: string): string {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    throw new BadFieldError("Body is not valid JSON");
  }
  if (!isObj(v)) throw new BadFieldError("Body must be an object");
  if (typeof v.id !== "string" || v.id === "") {
    throw new BadFieldError("id must be a non-empty string");
  }
  return v.id;
}

/** The items of GET /api/news, newest first. */
export function newsItems(
  store: Pick<Store, "news">,
  config: Pick<Config, "clients" | "projects">,
  now: number,
) {
  const projects = repoProjects(config);
  return store
    .news(now - 14 * DAY_MS, now - 7 * DAY_MS)
    .flatMap(({ id, kind, time, repo, payload, read }) => {
      const owner = projects.get(repo ?? "");
      if (!owner) return [];
      const { title, author, url } = payload;
      // Named one by one, so an excerpt or another payload key stays here.
      const vote = kind === "pr.vote" && "vote" in payload && payload.vote;
      return [
        {
          id,
          kind,
          time,
          title,
          author,
          url,
          repo,
          ...owner,
          read,
          ...(vote && { vote }),
        },
      ];
    });
}
