// The nesting box takes the client color of whatever Pellet talks about.
let picked = null;
let assigned = false;
let days = 1;
const opened = new Set();

const keyOf = (row) => row.id ?? row.title;
const timeOf = (row) => row.lastTime ?? row.time;
const nameOf = (row) =>
  row.projectId ? projectOf(row.projectId).name : row.path.split("/").pop();
const clientName = (row) =>
  row.clientId ? clientOf(row.clientId).name : "Unassigned";
const spoken = (row) =>
  since(timeOf(row))
    .replace("now", "less than a minute")
    .replace(/\b1 min$/, "1 minute")
    .replace(/ min$/, " minutes");
const newest = (a, b) => timeOf(b) - timeOf(a);
const byProject = (a, b) =>
  nameOf(a).localeCompare(nameOf(b)) || a.path.localeCompare(b.path);
const inState = (state) => sessions.filter((s) => s.state === state);

// A waiting session blocks work, so it always comes before news.
const queue = () =>
  isEmpty
    ? []
    : [
        ...inState("waiting").sort((a, b) => a.lastTime - b.lastTime),
        ...events.filter((e) => e.unread).sort(newest),
      ];

// Lit hole: needs you. Eyes: working. Dark hole: idle or read. Boarded up: ended.
function box(row) {
  const lit = row.state === "waiting" || row.unread;
  const inside = {
    running: '<circle cx="11" cy="21" r="2"/><circle cx="17" cy="21" r="2"/>',
    ended: '<path d="M8 21H20"/>',
  }[row.state];
  return nestBox(
    row.clientId && clientOf(row.clientId).color,
    lit,
    inside,
    row.state ?? "news",
  );
}

const assignSelect = (row) =>
  `<select data-assign="${esc(row.id)}" aria-label="Assign ${esc(nameOf(row))} to a project"><option value="">Assign to project</option>${clients
    .map(
      (c) =>
        `<optgroup label="${esc(c.name)}">${projects
          .filter((p) => p.clientId === c.id)
          .map((p) => `<option value="${p.id}">${esc(p.name)}</option>`)
          .join("")}</optgroup>`,
    )
    .join("")}</select>`;

const rowStart = (row, cls) =>
  `<li class="${cls}" data-row="${esc(keyOf(row))}" ${keyOf(row) === picked ? 'aria-current="true"' : ""}>${box(row)}`;
const pick = (row) =>
  `<button type="button" class="name" data-pick="${esc(keyOf(row))}">${esc(nameOf(row))}</button>`;

const needRow = (row) => `${rowStart(row, "need")}
  <div><p>${pick(row)} <span class="soft">${esc(clientName(row))}</span></p>
    <p><b>${row.kind ?? STATES[row.state]}</b> ${
      row.kind
        ? `<a href="#pr" data-open="${esc(row.title)}">${esc(row.title)}</a> <span class="soft">${esc(row.author)}</span>`
        : `<span class="code">${esc(row.branch)}</span>`
    }</p>
    ${row.text ? `<p class="soft">“${esc(row.text)}”</p>` : row.path ? `<p class="soft code">${esc(row.path)}</p>` : ""}
  </div>
  <time>${since(timeOf(row))}</time></li>`;

const sessionRow = (row) => `${rowStart(row, "line")}
  <span class="who">${pick(row)} <span class="soft">${esc(clientName(row))}</span></span>
  <span>${STATES[row.state]}</span>
  <span class="ticket">${row.ticket ?? '<span class="soft">No ticket</span>'}</span>
  <span class="num">${tokens(row.tokens)}</span><span class="num">${cost(row.cost)}</span>
  <time>${since(timeOf(row))}</time></li>`;

function sentence(row) {
  const name = nameOf(row);
  const title = `“${row.title}”`;
  switch (row.kind ?? row.state) {
    case "waiting":
      return row.clientId
        ? `${name} has waited for you for ${spoken(row)}.`
        : `${name} has waited ${spoken(row)}. Which project is it?`;
    case "running":
      return `${name} is working. Nothing for you to do.`;
    case "idle":
      return `${name} has been idle for ${spoken(row)}.`;
    case "ended":
      return `${name} ended ${spoken(row)} ago.`;
    case "Review requested":
      return `${row.author} wants your review of ${title}.`;
    case "Reply to you":
      return `${row.author} replied to you in ${title}.`;
    case "Mention":
      return `${row.author} mentioned you in ${title}.`;
    case "Approved":
      return `${row.author} approved ${title}.`;
    case "Changes rejected":
      return `${row.author} rejected ${title}.`;
    default:
      return `${row.author} commented on ${title}.`;
  }
}

// What Pellet says now: the words, his pose, and the buttons.
function message(row, mine) {
  if (isEmpty)
    return [
      "Hi, I'm Pellet. Pick a folder, and I'll read the project from its git remote.",
      "calm",
      `<a class="button" href="clients.html?${params}">Add your first project</a>`,
    ];
  if (!row) {
    const busy = inState("running").length;
    return [
      `Nothing needs you.${busy ? ` ${plural(busy, "session")} ${busy === 1 ? "is" : "are"} working.` : ""}`,
      "asleep",
      "",
    ];
  }
  const place = mine.indexOf(row) + 1;
  const next =
    mine.length > (place ? 1 : 0)
      ? `<button type="button" class="button plain" id="next">Next${place ? ` <span>${place} of ${mine.length}</span>` : ""}</button>`
      : "";
  if (assigned)
    return [
      `Done. ${row.path.split("/").pop()} now belongs to ${nameOf(row)}.`,
      "happy",
      next,
    ];
  const key = esc(keyOf(row));
  const act = row.kind
    ? `<a class="button" href="#pr" data-open="${key}">Open pull request</a>${row.unread ? `<button type="button" class="button plain" data-read="${key}">Mark read</button>` : ""}`
    : row.clientId
      ? `<button type="button" class="button" data-copy="${esc(row.path)}">Copy path</button>`
      : assignSelect(row);
  const calm = ["running", "idle", "ended"].includes(row.state);
  const pose = row.kind === "Approved" ? "happy" : calm ? "calm" : "tilt";
  return [sentence(row), pose, act + next];
}

// Fake usage: today comes from the sessions, longer ranges scale it per client.
const LONGER = {
  1: {},
  7: { fjord: 4.1, havn: 5.6, korn: 3.2, lyng: 2.4 },
  30: { fjord: 15.5, havn: 13.2, korn: 21.4, lyng: 8.7 },
};
function total(rows) {
  const by = (r) => (days === 1 ? 1 : (LONGER[days][r.clientId] ?? 1));
  const sum = (f) => rows.reduce((n, r) => n + f(r) * by(r), 0);
  const priced = rows.filter((r) => r.cost !== null);
  return {
    tokens: sum((r) => r.tokens),
    cost: priced.length ? sum((r) => r.cost ?? 0) : null,
    partial: priced.length > 0 && priced.length < rows.length,
    // Sessions overlap, so time grows more slowly than the sum.
    hours: sum((r) => r.tokens / 4.2e6) * rows.length ** -0.25,
  };
}
const hours = (h) =>
  `${Math.floor(h)} h ${String(Math.floor((h % 1) * 60)).padStart(2, "0")}`;
const money = (t) => `${cost(t.cost)}${t.partial ? "+" : ""}`;
const groups = (rows, key) => [...Map.groupBy(rows, key)];
const spend = (a, b) => (total(b[1]).cost ?? 0) - (total(a[1]).cost ?? 0);

const figures = (name, rows) => {
  const t = total(rows);
  return `<span class="label">${esc(name)}</span><span class="num soft">${hours(t.hours)}</span><span class="num">${money(t)}</span>`;
};
const fold = (key, head, body, extra = "") =>
  `<details data-fold="${key}" ${opened.has(key) ? "open" : ""}><summary>${head}</summary>${extra}${body}</details>`;

function renderUsage() {
  if (isEmpty) {
    $("usage").innerHTML =
      '<h2>Usage</h2><p class="soft">No usage in this period.</p>';
    return;
  }
  const all = total(sessions);
  const top = groups(sessions, (s) => s.clientId).sort(
    (a, b) => (a[0] === null) - (b[0] === null) || spend(a, b),
  );
  const most = Math.max(...top.map(([, rows]) => total(rows).cost ?? 0));
  const client = ([id, rows]) => {
    const meter = `<i class="meter" ${paint(id)}><i style="width:${((total(rows).cost ?? 0) / most) * 100}%"></i></i>`;
    const body = id
      ? groups(rows, (r) => r.projectId)
          .sort(spend)
          .map(([p, mine]) =>
            fold(
              p,
              figures(projectOf(p).name, mine),
              groups(mine, (r) => r.ticket)
                .map(
                  ([t, some]) =>
                    `<p class="leaf">${figures(t ?? "No ticket", some)}</p>`,
                )
                .join(""),
            ),
          )
          .join("")
      : rows
          .map(
            (r) =>
              `<p class="leaf">${figures(r.path, [r])}</p>${assignSelect(r)}`,
          )
          .join("");
    return fold(
      id ?? "none",
      figures(id ? clientOf(id).name : "Unassigned", rows) + meter,
      body,
    );
  };
  $("usage").innerHTML = `<h2>Usage</h2>
    <div class="range" role="group" aria-label="Period">${[1, 7, 30].map((d) => `<button type="button" data-days="${d}" aria-pressed="${d === days}">${d === 1 ? "Today" : `${d} days`}</button>`).join("")}</div>
    <p class="sum">${money(all)}</p>
    <p class="soft">estimated, ${Math.round(all.tokens / 1e6)}M tokens</p>
    <div class="table">${top.map(client).join("")}</div>
    ${all.partial ? '<p class="soft note">+ One model has no price, so its tokens are not in the cost.</p>' : ""}`;
}

function render(focus) {
  const mine = queue();
  const row = isEmpty
    ? undefined
    : [...sessions, ...events].find((r) => keyOf(r) === picked);
  tell(
    message(row, mine),
    row?.clientId && clientOf(row.clientId).color,
    mine.length,
  );
  renderUsage();
  document.title = mine.length ? `(${mine.length}) Holk` : "Holk";
  if (isEmpty) {
    $("work").innerHTML =
      '<h1>No projects yet</h1><p class="soft">Your AI sessions and pull request news show up here after you add a project.</p>';
    return;
  }
  const working = inState("running").sort(byProject);
  const idle = inState("idle").sort(byProject);
  const read = events.filter((e) => !e.unread).sort(newest);
  const ended = inState("ended").sort(byProject);
  $("work").innerHTML =
    `<h1 tabindex="-1">${mine.length ? `${plural(mine.length, "thing")} ${mine.length === 1 ? "needs" : "need"} you` : "All quiet"}</h1>
    ${mine.length ? list("rows", mine, needRow) : '<p class="soft">No session waits, and no pull request news is unread.</p>'}
    ${read.length ? fold("read", `Earlier news (${read.length})`, list("rows", read, needRow)) : ""}
    <h2>Sessions <small>${working.length} working, ${idle.length} idle</small></h2>
    ${list("rows", [...working, ...idle], sessionRow)}
    ${fold("ended", `Ended in the last 24 hours (${ended.length})`, list("rows", ended, sessionRow))}`;
  if (focus)
    (
      document.querySelector(focus) ?? document.querySelector("#work h1")
    ).focus();
}

function restart(focus) {
  picked = queue().length ? keyOf(queue()[0]) : null;
  assigned = false;
  render(focus);
}

function choose(key, focus) {
  picked = key;
  assigned = false;
  render(focus);
}

document.addEventListener("click", (e) => {
  const hit = (selector) => e.target.closest(selector);
  const news = hit("[data-open], [data-read]");
  const copy = hit("[data-copy]");
  const range = hit("[data-days]");
  const row = hit("[data-row]");
  if (hit('[href^="#"]')) e.preventDefault();
  if (news) {
    const title = news.dataset.open ?? news.dataset.read;
    const mine = queue();
    const at = mine.findIndex((r) => keyOf(r) === title);
    events.find((n) => n.title === title).unread = false;
    const after = queue();
    if (at < 0 || !after.length) restart("#answers .button");
    else choose(keyOf(after[at % after.length]), "#answers .button");
  } else if (copy) {
    navigator.clipboard?.writeText(copy.dataset.copy);
    copy.textContent = "Copied";
  } else if (range) {
    days = Number(range.dataset.days);
    renderUsage();
    document.querySelector(`[data-days="${days}"]`).focus();
  } else if (hit("#next")) {
    const mine = queue();
    const at = mine.findIndex((r) => keyOf(r) === picked);
    choose(keyOf(mine[(at + 1) % mine.length]), "#next");
    // On a narrow page the box is on top, and scrolling would hide Next.
    if (matchMedia("(min-width: 861px)").matches)
      document
        .querySelector('[aria-current="true"][data-row]')
        .scrollIntoView({ block: "nearest" });
  } else if (row && !hit("select")) {
    choose(row.dataset.row, `[data-pick="${CSS.escape(row.dataset.row)}"]`);
  }
});
document.addEventListener("change", (e) => {
  const s = sessions.find((r) => r.id === e.target.dataset?.assign);
  if (!s || !e.target.value) return;
  s.projectId = e.target.value;
  s.clientId = projectOf(s.projectId).clientId;
  picked = s.id;
  assigned = true;
  render("#next");
});
document.addEventListener(
  "toggle",
  (e) => {
    const key = e.target.dataset?.fold;
    if (key) opened[e.target.open ? "add" : "delete"](key);
  },
  true,
);

restart();
renderBar();
document.querySelector("#bar p").textContent =
  "Client and project names, pull request news, read and unread state, and failing provider polls have no endpoint yet.";
