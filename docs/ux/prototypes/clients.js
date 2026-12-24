// Clients & projects. The large box shows the color you pick. Nothing is saved: a reload starts over.
const COLORS = {
  Red: "#B23A2B",
  Blue: "#2A6DA6",
  Ochre: "#8F6410",
  Purple: "#84478A",
  Teal: "#1F7168",
  Indigo: "#5558B0",
  Pink: "#A8386B",
  Slate: "#59626E",
};
// The open form: { type: "folder" | "project" | "client", draft, isNew, words, tokens }.
let form = null;
let picked = null;
let done = "";

if (isQuiet || isEmpty)
  for (const c of clients) for (const k of c.connections) k.token = "saved";
if (isQuiet) folders.length = 0;
if (isEmpty) clients.length = projects.length = sessions.length = 0;

const base = (path) => path.split("/").pop();
const titled = (s) =>
  s.charAt(0).toUpperCase() + s.slice(1).replaceAll("-", " ");
const at = (key) => key.split(".").reduce((o, k) => o[k], form.draft);
const put = (key, value) => {
  const keys = key.split(".");
  const last = keys.pop();
  keys.reduce((o, k) => o[k], form.draft)[last] = value;
};
const connect = (organization) => ({
  id: `new-${Date.now()}-${organization}`,
  organization,
  token: "missing",
});
const newClient = (organization) => ({
  id: `client-${Date.now()}`,
  name: organization ? titled(organization) : "",
  color:
    Object.values(COLORS).find((c) => !clients.some((k) => k.color === c)) ??
    COLORS.Slate,
  ticketRegex: "[A-Z]+-\\d+",
  connections: [connect(organization ?? "")],
});
const draftClient = () =>
  form.type === "client"
    ? form.draft
    : form.draft.clientId === "new"
      ? form.draft.client
      : clientOf(form.draft.clientId);

function ticketIn(pattern, branch) {
  try {
    return pattern ? (branch.match(new RegExp(pattern))?.[0] ?? "") : "";
  } catch {
    return null;
  }
}
// Real branches of this client or project, so you see what a pattern finds.
function preview(pattern) {
  if (ticketIn(pattern, "") === null) return "This pattern is not valid.";
  const { draft, type } = form;
  const paths = (draft.paths ?? []).map((p) => p.path);
  const branches = [
    ...folders.filter((f) => paths.includes(f.path)),
    ...sessions.filter((s) =>
      type === "client" ? s.clientId === draft.id : s.projectId === draft.id,
    ),
  ].map((r) => r.branch);
  return (
    [...new Set(branches)]
      .slice(0, 3)
      .map(
        (b) => `${esc(b)} <b>${esc(ticketIn(pattern, b)) || "No ticket"}</b>`,
      )
      .join("<br>") || "No branches to test it on yet."
  );
}

const input = (label, key, attrs = "") =>
  `<label>${label}<input data-key="${key}" value="${esc(at(key))}" ${attrs}></label>`;
const select = (label, key, options) =>
  `<label>${label}<select data-key="${key}" data-redraw>${options
    .map(
      ([value, text]) =>
        `<option value="${esc(value)}" ${value === at(key) ? "selected" : ""}>${esc(text)}</option>`,
    )
    .join("")}</select></label>`;
const colors = (key, inherited) =>
  `<fieldset class="colors"><legend>Color</legend>${[
    ...(inherited === undefined ? [] : [["Same as client", ""]]),
    ...Object.entries(COLORS),
  ]
    .map(
      ([name, value]) =>
        `<label title="${name}"><input type="radio" name="${key}" data-key="${key}" value="${value}" ${value === at(key) ? "checked" : ""}>${nestBox(value || inherited)}<span class="${value ? "sr" : ""}">${name}</span></label>`,
    )
    .join("")}</fieldset>`;
const pattern = (key, inherited) =>
  `<div>${input("Ticket pattern", key, `spellcheck="false" data-pattern="${esc(inherited ?? "")}" placeholder="${esc(inherited ?? "")}"`)}
    <p class="hint" data-preview="${key}">${preview(at(key) || inherited)}</p></div>`;

const TOKENS = {
  saved: "Saved in your keyring",
  refused: "Azure DevOps refused the saved token",
  missing: "Needed to read pull requests",
};
const clientFields = (pre, client) => `
  ${input("Client name", `${pre}name`, "required")}
  ${colors(`${pre}color`)}
  ${pattern(`${pre}ticketRegex`)}
  ${client.connections
    .map(
      (k, i) => `<div class="pair">
        ${input("Azure DevOps organization", `${pre}connections.${i}.organization`, `data-organization="${k.id}"`)}
        <label>Access token<input type="password" data-token="${k.id}" value="${esc(form.tokens[k.id] ?? "")}" autocomplete="off" placeholder="${TOKENS[k.token]}"></label>
      </div>`,
    )
    .join("")}
  <div><button type="button" class="link" data-more="connection">Add another organization</button>
  <p class="hint">Tokens go to your system keyring, never to a file.</p></div>`;

function projectFields() {
  const { draft, isNew } = form;
  const client = draftClient();
  const options = [
    ["", "AI use only"],
    ...(client?.connections ?? []).map((k) => [
      k.id,
      k.organization || "New organization",
    ]),
  ];
  const more = `${colors("color", client?.color ?? "")}${pattern("ticketRegex", client?.ticketRegex ?? "")}
    ${input("Check pull requests every (minutes)", "pollMinutes", 'type="number" min="1" required')}`;
  return `${input("Project name", "name", "required")}
    <label>Client<select data-key="clientId" data-redraw required>
      <option value="">Choose a client</option>
      ${[...clients, { id: "new", name: "New client" }].map((c) => `<option value="${c.id}" ${c.id === draft.clientId ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
    </select></label>
    ${draft.clientId === "new" ? `<fieldset class="inner"><legend>New client</legend>${clientFields("client.", draft.client)}</fieldset>` : ""}
    ${draft.paths
      .map(
        (p, i) => `<div class="pair three">
          ${input("Folder", `paths.${i}.path`, "required data-path")}
          ${select("Pull requests from", `paths.${i}.connectionId`, options)}
          ${p.connectionId ? input("Repository", `paths.${i}.repo`, "required") : ""}
          ${draft.paths.length > 1 ? `<button type="button" class="link" data-remove="${i}">Remove<span class="sr"> ${esc(p.path)}</span></button>` : ""}
        </div>`,
      )
      .join("")}
    <button type="button" class="link" data-more="path">Add another folder</button>
    ${isNew ? `<details><summary>Color, tickets and timing</summary><div class="fields">${more}</div></details>` : more}`;
}

function formHtml() {
  const { type, draft, isNew } = form;
  const title =
    type === "folder"
      ? "Add project"
      : isNew
        ? `Add ${type}`
        : `Edit ${esc(draft.name)}`;
  const body = {
    folder:
      () => `<label>Folder<input id="path" list="known" required spellcheck="false" placeholder="~/work/my-project"></label>
      <datalist id="known">${folders.map((f) => `<option value="${esc(f.path)}">`).join("")}</datalist>`,
    client: () => clientFields("", draft),
    project: projectFields,
  }[type]();
  const go = type === "folder" ? "Read folder" : isNew ? title : "Save";
  return `<h1 tabindex="-1">${title}</h1><form class="editor" aria-label="${title}">
    <div class="fields">${body}</div>
    <p class="buttons"><button class="button strong">${go}</button><button type="button" class="link" data-cancel>Cancel</button></p></form>`;
}

const badToken = (c) => c.connections.find((k) => k.token !== "saved");
const colorOf = (p) => p.color || clientOf(p.clientId).color;
const queue = () => [
  ...clients.filter(badToken).map((c) => `client:${c.id}`),
  ...folders.map((f) => `folder:${f.path}`),
];
const find = (key) => {
  const [type, ...id] = (key ?? "").split(":");
  const from = { client: clients, project: projects, folder: folders }[type];
  return [type, from?.find((r) => (r.id ?? r.path) === id.join(":"))];
};

const item = (key, name, svg, words, side = "", cls = "") => {
  const button = `<button type="button" class="name" data-pick="${esc(key)}">${esc(name)}</button>`;
  return `<li class="need ${cls}" data-row="${esc(key)}" ${key === picked ? 'aria-current="true"' : ""}>${svg}
    <div>${cls ? `<h2>${button}</h2>` : `<p>${button}</p>`}${words}</div><span class="soft side">${side}</span></li>`;
};
const folderItem = (f) =>
  item(
    `folder:${f.path}`,
    base(f.path),
    nestBox("", true),
    `<p class="soft">${esc(f.path)}</p>`,
    `Last session ${f.last}`,
  );
function projectItem(p) {
  const { connections } = clientOf(p.clientId);
  const source = ({ connectionId, repo }) =>
    connectionId
      ? `${esc(connections.find((k) => k.id === connectionId).organization)} / ${esc(repo)}`
      : "AI use only";
  return item(
    `project:${p.id}`,
    p.name,
    nestBox(colorOf(p)),
    p.paths
      .map(
        (k) => `<p>${esc(k.path)} <span class="soft">${source(k)}</span></p>`,
      )
      .join(""),
    p.ticketRegex ? `Tickets ${esc(p.ticketRegex)}` : "",
  );
}
function clientList(c) {
  const bad = badToken(c);
  const mine = projects.filter((p) => p.clientId === c.id);
  const organizations = c.connections.map((k) => esc(k.organization));
  const facts = `<p class="soft">${organizations.join(", ") || "No Azure DevOps organization"}</p>
    ${bad ? `<p><b>${bad.token === "refused" ? "Token refused" : "Token missing"}</b> No pull request news from ${esc(bad.organization)}</p>` : ""}
    ${mine.length ? "" : '<p class="soft">No projects yet</p>'}`;
  return `<ul class="rows pole" aria-label="${esc(c.name)}">${item(
    `client:${c.id}`,
    c.name,
    nestBox(c.color, bad),
    facts,
    c.ticketRegex ? `Tickets ${esc(c.ticketRegex)}` : "",
    "client",
  )}${mine.map(projectItem).join("")}</ul>`;
}

const assignSelect = (f) =>
  projects.length
    ? `<select data-assign="${esc(f.path)}" aria-label="Assign ${esc(base(f.path))} to a project"><option value="">Assign to project</option>${clients
        .map(
          (c) =>
            `<optgroup label="${esc(c.name)}">${projects
              .filter((p) => p.clientId === c.id)
              .map((p) => `<option value="${p.id}">${esc(p.name)}</option>`)
              .join("")}</optgroup>`,
        )
        .join("")}</select>`
    : "";

// What Pellet says now: the words, his pose, and the buttons.
function message() {
  if (form) return [form.words, "tilt", ""];
  const mine = queue();
  const place = mine.indexOf(picked) + 1;
  const next =
    mine.length > (place ? 1 : 0)
      ? `<button type="button" class="button plain" id="next">Next${place ? ` <span>${place} of ${mine.length}</span>` : ""}</button>`
      : "";
  if (done) return [done, "happy", next];
  const [type, row] = find(picked);
  const edit = (words, fix = "") =>
    `<button type="button" class="button" data-edit="${type}" data-id="${esc(row.id)}" data-fix="${esc(fix)}">${words}</button>${next}`;
  if (type === "folder") {
    const owner = ownerOf(row.organization);
    const hello = clients.length ? "" : "Hi, I'm Pellet. ";
    return [
      `${hello}${base(row.path)} has AI sessions but no project.${owner ? ` Its git remote points to ${owner.name}.` : ""}`,
      "tilt",
      `<button type="button" class="button" data-read="${esc(row.path)}">Set up project</button>${assignSelect(row)}${next}`,
    ];
  }
  if (type === "client") {
    const bad = badToken(row);
    if (bad)
      return [
        `${bad.token === "refused" ? "Azure DevOps refused the token for" : "I have no token for"} ${row.name}, so I get no pull request news from there.`,
        "tilt",
        edit("Paste a new token", bad.id),
      ];
    const n = projects.filter((p) => p.clientId === row.id).length;
    return [
      `${row.name} has ${plural(n, "project")}. This is their color everywhere in Holk.`,
      "calm",
      edit("Edit client"),
    ];
  }
  if (type === "project") {
    const news = row.paths.some((p) => p.connectionId);
    return [
      `${row.name} has ${plural(row.paths.length, "folder")}. ${news ? `I check its pull requests every ${plural(Number(row.pollMinutes), "minute")}.` : "I count your AI use there."}`,
      "calm",
      edit("Edit project"),
    ];
  }
  return [
    `Everything is set up: ${plural(projects.length, "project")} for ${plural(clients.length, "client")}.`,
    "asleep",
    "",
  ];
}

function currentColor() {
  if (form?.type === "folder") return "";
  if (form) return form.draft.color || draftClient()?.color;
  const [type, row] = find(picked);
  return type === "project" ? colorOf(row) : row?.color;
}

function render(focus) {
  const more = document.querySelector(".editor details")?.open;
  tell(message(), currentColor(), queue().length);
  $("work").innerHTML = form
    ? formHtml()
    : `<div class="title"><h1 tabindex="-1">Clients &amp; projects</h1>
        <button type="button" class="button strong" id="add">Add project</button>
        <button type="button" class="button plain" id="add-client">Add client</button></div>
      ${folders.length ? `<h2>Folders without a project <small>${folders.length}</small></h2>${list("rows", folders, folderItem)}` : ""}
      ${clients.map(clientList).join("")}`;
  if (more) document.querySelector(".editor details").open = true;
  if (focus)
    (document.querySelector(focus) ?? document.querySelector("h1")).focus();
}

const rowButton = (key) => `[data-pick="${CSS.escape(key)}"]`;
function choose(key, focus) {
  picked = key;
  done = "";
  render(focus);
}
function open(type, draft, isNew, words, focus) {
  done = "";
  form = { type, draft, isNew, words, tokens: {} };
  render(focus ?? ".editor [data-key]");
  scrollTo(0, 0);
}
const ownerOf = (organization) =>
  organization &&
  clients.find((c) =>
    c.connections.some((k) => k.organization === organization),
  );

// Pellet says what git told him, and the form is filled in to match.
function read(path) {
  const f = folders.find((k) => k.path === path);
  const org = f.organization;
  const owner = ownerOf(org);
  const client = newClient(org);
  const known = owner?.connections.find((k) => k.organization === org);
  const words = owner
    ? `This is ${base(path)} from the ${org} organization. That's ${owner.name}, so I filled in the rest.`
    : org
      ? `I haven't seen the ${org} organization before, so I set up a new client. It needs a token before I can read pull requests.`
      : f.other
        ? `This one is on ${f.other}. I can only read pull requests from Azure DevOps, but I can count your AI use. Which client is it for?`
        : "This folder has no git remote, so there are no pull requests to read. I can still count your AI use. Which client is it for?";
  open(
    "project",
    {
      id: `project-${Date.now()}`,
      name: titled(base(path)),
      clientId: owner?.id ?? (org ? "new" : ""),
      client,
      color: "",
      ticketRegex: "",
      pollMinutes: 2,
      paths: [
        {
          path,
          repo: base(path),
          connectionId: known?.id ?? (org ? client.connections[0].id : ""),
        },
      ],
    },
    true,
    words,
  );
}

function forget(paths) {
  for (const { path } of paths) {
    const i = folders.findIndex((f) => f.path === path);
    if (i >= 0) folders.splice(i, 1);
  }
}

function save() {
  const { type, draft, isNew } = form;
  const client = draftClient();
  for (const k of client.connections) if (form.tokens[k.id]) k.token = "saved";
  client.connections = client.connections.filter((k) => k.organization);
  if (type === "project") {
    if (draft.clientId === "new") clients.push(client);
    draft.clientId = client.id;
    delete draft.client;
    for (const p of draft.paths)
      if (!client.connections.some((k) => k.id === p.connectionId))
        p.connectionId = "";
    // A folder you remove has sessions, so it is without a project again.
    for (const { path } of projectOf(draft.id)?.paths ?? [])
      if (!draft.paths.some((p) => p.path === path))
        folders.push({ path, last: "recently", branch: "main" });
    forget(draft.paths);
  }
  const all = type === "client" ? clients : projects;
  if (isNew) all.push(draft);
  else
    Object.assign(
      all.find((r) => r.id === draft.id),
      draft,
    );
  const follows = draft.paths?.some(
    (p) =>
      client.connections.find((k) => k.id === p.connectionId)?.token ===
      "saved",
  );
  done = !isNew
    ? `Saved. ${draft.name} is up to date.`
    : type === "client"
      ? `Done. ${draft.name} is ready for its first project.`
      : `Done. ${draft.name} belongs to ${client.name}. ${follows ? `I'll check its pull requests every ${draft.pollMinutes} minutes.` : "I'll count your AI use there."}`;
  form = null;
  picked = `${type}:${draft.id}`;
  render(rowButton(picked));
}

document.addEventListener("click", (e) => {
  const hit = (selector) => e.target.closest(selector);
  const edit = hit("[data-edit]");
  const more = hit("[data-more]")?.dataset.more;
  const remove = hit("[data-remove]");
  const row = hit("[data-row]");
  if (hit("#add"))
    open(
      "folder",
      {},
      true,
      "Which folder is it? I'll read the rest from its git remote.",
      "#path",
    );
  else if (hit("#add-client"))
    open(
      "client",
      newClient(),
      true,
      "Who is the client? Pick a color, and I'll paint the box.",
    );
  else if (hit("[data-read]")) read(hit("[data-read]").dataset.read);
  else if (edit) {
    const { edit: type, id, fix } = edit.dataset;
    const [, found] = find(`${type}:${id}`);
    const draft = structuredClone(found);
    if (type === "project") draft.client = newClient();
    open(
      type,
      draft,
      false,
      fix
        ? `Paste a new token for ${found.name}. It goes straight to your system keyring.`
        : `You're changing ${found.name}. Changes here count for old sessions too.`,
      fix && `[data-token="${fix}"]`,
    );
  } else if (more === "path") {
    form.draft.paths.push({ path: "", repo: "", connectionId: "" });
    render(`[data-key="paths.${form.draft.paths.length - 1}.path"]`);
  } else if (more) {
    draftClient().connections.push(connect(""));
    render();
    [...document.querySelectorAll("[data-organization]")].pop().focus();
  } else if (remove) {
    form.draft.paths.splice(Number(remove.dataset.remove), 1);
    render('[data-more="path"]');
  } else if (hit("[data-cancel]")) {
    form = null;
    render(picked ? rowButton(picked) : "h1");
  } else if (hit("#next")) {
    const mine = queue();
    choose(mine[(mine.indexOf(picked) + 1) % mine.length], "#next");
    if (matchMedia("(min-width: 861px)").matches)
      document
        .querySelector("[data-row][aria-current]")
        .scrollIntoView({ block: "nearest" });
  } else if (row) choose(row.dataset.row, rowButton(row.dataset.row));
});

document.addEventListener("input", (e) => {
  const box = e.target;
  const { key, token, organization, pattern: inherited } = box.dataset;
  box.setCustomValidity("");
  if (token) form.tokens[token] = box.value;
  if (!key) return;
  put(key, box.value);
  if (box.type === "radio") paintHouse(currentColor());
  if (organization)
    for (const o of document.querySelectorAll(
      `option[value="${CSS.escape(organization)}"]`,
    ))
      o.textContent = box.value || "New organization";
  if (inherited !== undefined) {
    const value = box.value || inherited;
    document.querySelector(`[data-preview="${key}"]`).innerHTML =
      preview(value);
    if (ticketIn(value, "") === null)
      box.setCustomValidity("This pattern is not valid.");
  }
});

document.addEventListener("change", (e) => {
  const { assign, key, redraw } = e.target.dataset;
  if (assign && e.target.value) {
    const p = projectOf(e.target.value);
    const { organization } = folders.find((f) => f.path === assign);
    const known = clientOf(p.clientId).connections.find(
      (k) => k.organization === organization,
    );
    p.paths.push({
      path: assign,
      repo: base(assign),
      connectionId: known?.id ?? "",
    });
    forget([{ path: assign }]);
    done = `Done. ${base(assign)} now belongs to ${p.name}.`;
    picked = `project:${p.id}`;
    render("#next");
  } else if (redraw !== undefined) {
    // Another client has other organizations, so the old choice cannot stay.
    if (key === "clientId")
      for (const p of form.draft.paths)
        if (!draftClient()?.connections.some((k) => k.id === p.connectionId))
          p.connectionId = "";
    render(`[data-key="${key}"]`);
  }
});

document.addEventListener("submit", (e) => {
  e.preventDefault();
  const refuse = (box, words) => {
    box.setCustomValidity(words);
    box.reportValidity();
  };
  const taken = (path) =>
    projects.find(
      (p) => p.id !== form.draft.id && p.paths.some((k) => k.path === path),
    );
  if (form.type === "folder") {
    const path = $("path").value.trim();
    const owner = taken(path);
    if (owner) refuse($("path"), `${owner.name} already has this folder.`);
    else if (!folders.some((f) => f.path === path))
      refuse(
        $("path"),
        "I can't find that folder. The prototype only knows the suggested ones.",
      );
    else read(path);
    return;
  }
  for (const box of document.querySelectorAll("[data-path]")) {
    const owner = taken(box.value.trim());
    if (owner) return refuse(box, `${owner.name} already has this folder.`);
  }
  save();
});

picked = queue()[0] ?? null;
render();
renderBar();
document.querySelector("#bar p").textContent =
  "Reading and saving clients, projects and tokens, reading a git remote, and checking a token have no endpoint yet.";
