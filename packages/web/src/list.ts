import type { Client, Project } from "./api.js";
import {
  baseName,
  type Html,
  html,
  ignoreButton,
  nestBox,
  plural,
} from "./html.js";
import type { LooseFolder, State } from "./screen.js";

function ago(time: number): string {
  const min = Math.floor((Date.now() - time) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${plural(hours, "hour")} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${plural(days, "day")} ago`;
  return `${plural(Math.floor(days / 7), "week")} ago`;
}

function item(
  picked: string | null,
  key: string,
  name: string,
  box: Html,
  body: Html,
  side: Html,
  client = false,
): Html {
  const button = html`<button type="button" class="name" data-pick="${key}">${name}</button>`;
  return html`<li class="need${client ? " client" : ""}" data-row="${key}"${key === picked ? html` aria-current="true"` : ""}>${box}<div>${client ? html`<h2>${button}</h2>` : html`<p>${button}</p>`}${body}</div><div class="side">${side}</div></li>`;
}

const tickets = (pattern: string | undefined) =>
  pattern ? html`<p class="soft">Tickets ${pattern}</p>` : "";

const folderItem = (f: LooseFolder, picked: string | null) =>
  item(
    picked,
    `folder:${f.path}`,
    baseName(f.path),
    nestBox("", false),
    html`<p class="soft">${f.path}</p>`,
    html`<a class="button plain" href="#project=${encodeURIComponent(f.path)}">Set up project<span class="sr"> for ${baseName(f.path)}</span></a> ${ignoreButton(f.path, true)}<p class="soft">Last session ${ago(f.lastTime)}</p>`,
  );

function projectItem(p: Project, client: Client, picked: string | null) {
  const paths = p.paths ?? [];
  const lines = paths.map((k) => {
    const connection = client.connections?.find((c) => c.id === k.connectionId);
    const source = connection
      ? `${connection.organization} / ${k.repo ?? ""}`
      : "AI use only";
    return html`<p>${k.path} <span class="soft">${source}</span></p>`;
  });
  return item(
    picked,
    `project:${p.id}`,
    p.name,
    nestBox(p.color || client.color || "", false),
    paths.length
      ? html`${lines}`
      : html`<p class="soft">No folders. Nothing is counted here.</p>`,
    html`<a class="link" href="#edit=${encodeURIComponent(p.id)}">Edit<span class="sr"> ${p.name}</span></a>${tickets(p.ticketRegex)}`,
  );
}

function clientList(client: Client, state: State): Html {
  const connections = client.connections ?? [];
  const bad = connections.filter(
    (c) => c.tokenState === "refused" || c.tokenState === "missing",
  );
  const projects = state.config.projects.filter(
    (p) => p.clientId === client.id,
  );
  const href = `#client=${encodeURIComponent(client.id)}`;
  const organizations =
    connections.map((c) => c.organization).join(", ") ||
    "No Azure DevOps organization";
  const body = html`<p class="soft">${organizations}</p>${bad.map(
    (c) =>
      html`<p><b>Token ${c.tokenState}.</b> No pull request news from ${c.organization}.</p>`,
  )}${projects.length ? "" : html`<p class="soft">No projects yet</p>`}`;
  const side = html`${bad.map(
    (c) =>
      html`<a class="button plain" href="${href}:${encodeURIComponent(c.id)}">Paste a new token<span class="sr"> for ${client.name}, ${c.organization}</span></a> `,
  )}<a class="link" href="${href}">Edit<span class="sr"> ${client.name}</span></a>${tickets(client.ticketRegex)}`;
  return html`<ul class="rows pole" aria-label="${client.name}">${item(
    state.picked,
    `client:${client.id}`,
    client.name,
    nestBox(client.color ?? "", bad.length > 0),
    body,
    side,
    true,
  )}${projects.map((p) => projectItem(p, client, state.picked))}</ul>`;
}

/** The folders may be older than the config, so the ignored ones are dropped here. */
export const looseNow = ({ folders, config }: State): LooseFolder[] =>
  folders.filter(
    ({ path }) =>
      !(config.ignoredPaths ?? []).some(
        (p) =>
          path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}\\`),
      ),
  );

/** `readFor` is the ignored list, as JSON, at the last read of the folders. */
export const staleFolders = (
  readFor: string | undefined,
  { ignoredPaths = [] }: State["config"],
): boolean => readFor !== JSON.stringify(ignoredPaths);

export function listView(state: State): Html {
  const { foldersError, picked, ignoreError } = state;
  const folders = looseNow(state);
  const failed = (ignored: boolean) =>
    ignoreError?.ignored === ignored && html`<p>${ignoreError.message}</p>`;
  const loose =
    folders.length || foldersError
      ? html`<h2>Folders without a project${folders.length ? html` <small>${folders.length}</small>` : ""}</h2>${foldersError ? html`<p>${foldersError}</p>` : ""}${failed(true)}<ul class="rows">${folders.map((f) => folderItem(f, picked))}</ul>`
      : "";
  const paths = state.config.ignoredPaths ?? [];
  const ignored = paths.length
    ? html`<h2>Ignored folders <small>${paths.length}</small></h2>${failed(false)}<ul class="rows ignored">${paths.map((path) => html`<li><span>${path}</span>${ignoreButton(path, false)}</li>`)}</ul>`
    : "";
  return html`<div class="title"><h1 tabindex="-1">Clients &amp; projects</h1><a class="button strong" id="add" href="#add">Add project</a></div>${loose}${state.config.clients.map((c) => clientList(c, state))}${ignored}`;
}
