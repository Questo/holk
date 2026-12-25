import type { Client } from "./api.js";
import { baseName, type Html, html, ignoreButton, plural } from "./html.js";
import { looseNow } from "./list.js";
import type { Say, State } from "./screen.js";

type Row = Pick<Say, "words" | "pose" | "color"> & { action: Html };

const badTokens = (c: Client) =>
  (c.connections ?? []).filter(
    (k) => k.tokenState === "refused" || k.tokenState === "missing",
  );

const link = (href: string, text: string) =>
  html`<a class="button" href="${href}">${text}</a>`;

/** What Pellet says about one row, or null when the row is gone. */
function about(state: State, key: string): Row | null {
  const { clients, projects, mascot } = state.config;
  const split = key.indexOf(":");
  const type = key.slice(0, split);
  const id = key.slice(split + 1);

  if (type === "folder" && state.folders.some((f) => f.path === id)) {
    const hello = mascot && !clients.length ? "Hi, I'm Pellet. " : "";
    return {
      words: `${hello}${baseName(id)} has AI sessions but no project.`,
      pose: "tilt",
      color: "",
      action: html`${link(`#project=${encodeURIComponent(id)}`, "Set up project")}${ignoreButton(id, true)}`,
    };
  }

  const client = type === "client" && clients.find((c) => c.id === id);
  if (client) {
    const color = client.color ?? "";
    const bad = badTokens(client)[0];
    if (bad)
      return {
        words:
          bad.tokenState === "refused"
            ? `Azure DevOps refused the token for ${client.name}, so I get no pull request news from ${bad.organization}.`
            : `I have no token for ${bad.organization}, so I get no pull request news from there.`,
        pose: "tilt",
        color,
        action: link(
          `#client=${encodeURIComponent(client.id)}:${encodeURIComponent(bad.id)}`,
          "Paste a new token",
        ),
      };
    const n = projects.filter((p) => p.clientId === id).length;
    return {
      words: `${client.name} has ${plural(n, "project")}. This is their color everywhere in Holk.`,
      pose: "calm",
      color,
      action: link(`#client=${encodeURIComponent(client.id)}`, "Edit client"),
    };
  }

  const project = type === "project" && projects.find((p) => p.id === id);
  if (!project) return null;
  const paths = project.paths ?? [];
  const has = `${project.name} has ${plural(paths.length, "folder")}.`;
  const minutes = plural(
    Math.round((project.pollSeconds ?? 120) / 6) / 10,
    "minute",
  );
  let words = `${has} I count your AI use there.`;
  if (!paths.length)
    words = `${project.name} has no folders, so there is nothing to count. Add one, or delete the project.`;
  else if (paths.some((p) => p.connectionId))
    words = `${has} I check its pull requests every ${minutes}.`;
  return {
    words,
    pose: "calm",
    // "" means "same as client".
    color:
      project.color ||
      clients.find((c) => c.id === project.clientId)?.color ||
      "",
    action: link(`#edit=${encodeURIComponent(project.id)}`, "Edit project"),
  };
}

/** What Pellet says when no row is picked and the queue is empty. */
function rest({ config, folders, foldersError }: State): Row {
  const { clients, projects, mascot } = config;
  const none = { color: "", action: html`` };
  if (!clients.length) {
    const hello = mascot ? "Hi, I'm Pellet. " : "";
    return {
      ...none,
      words: `${hello}Pick a folder, and I'll read the project from its git remote.`,
      pose: "calm",
      action: folders.length ? html`` : link("#add", "Add your first project"),
    };
  }
  if (foldersError) return { ...none, words: foldersError, pose: "calm" };
  return {
    ...none,
    words: `Everything is set up: ${plural(projects.length, "project")} for ${plural(clients.length, "client")}.`,
    pose: "asleep",
  };
}

export function listSay(read: State): Say {
  const state = { ...read, folders: looseNow(read) };
  const { config, folders, picked, done, doneKind } = state;
  // shortcut: a row key names a client, so a client's second bad token shows
  // after the first is fixed. Needs a key per connection in the contract.
  const queue = [
    ...config.clients
      .filter((c) => badTokens(c).length)
      .map((c) => `client:${c.id}`),
    ...folders.map((f) => `folder:${f.path}`),
  ];
  let key = picked ?? "";
  let row = about(state, key);
  if (!row) {
    key = queue[0] ?? "";
    row = about(state, key);
  }
  const { words, pose, color, action } = row ?? rest(state);
  const count = config.clients.flatMap(badTokens).length;
  if (done && doneKind) {
    // The focus of "Ignore" from the bubble goes to "Next".
    const next =
      doneKind === "ignored" &&
      queue.length > 0 &&
      html`<button type="button" class="button plain" data-pick="${queue[0]}">Next</button>`;
    return {
      words: done,
      pose: "calm",
      color: "",
      count,
      actions: html`${next}`,
    };
  }
  if (done)
    return { words: done, pose: "happy", color, count, actions: html`` };

  const at = queue.indexOf(key);
  const more = queue.length > (at < 0 ? 0 : 1);
  const next =
    more &&
    html`<button type="button" class="button plain" data-pick="${queue[(at + 1) % queue.length]}">Next${at < 0 ? "" : ` ${at + 1} of ${queue.length}`}</button>`;
  return { words, pose, color, count, actions: html`${action}${next}` };
}
