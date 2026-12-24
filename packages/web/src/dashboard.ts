// The entry of the dashboard. Only entries and `dom.ts` may touch `document`.

import {
  ApiError,
  assignPath,
  getConfig,
  getNews,
  getSessions,
  getUsage,
  markRead,
  saveConfig,
} from "./api.js";
import {
  bubbleRow,
  type Dash,
  type Days,
  isNews,
  nextRow,
  parseDays,
  queue,
  rangeStart,
} from "./dashboard-model.js";
import { dashboardSay } from "./dashboard-say.js";
import { fresh, put } from "./dom.js";
import { footView, guideView } from "./guide.js";
import type { Html } from "./html.js";
import { needsView } from "./needs-view.js";
import { sessionsView } from "./sessions-view.js";
import { buildUsage } from "./usage-model.js";
import { usageView } from "./usage-view.js";

/** Blocked or unreadable storage gives Today. */
function storedDays(): Days {
  try {
    return parseDays(localStorage.getItem("days"));
  } catch {
    return 1;
  }
}

const dash: Dash = {
  now: Date.now(),
  online: true,
  config: null,
  sessions: null,
  sessionsError: "",
  news: [],
  newsError: "",
  failedRepos: [],
  usage: null,
  usageError: "",
  days: storedDays(),
  picked: null,
  done: null,
  copy: "",
};

let readAt = 0; // When the sessions on the page were read.
let saveError = "";
let saves = 0;
let returned = false; // The tab was shown again: the next read may move the bubble.
let reading: Promise<void> | null = null;
let readingUsage = false;
let copyFor: string | undefined; // The row whose path was copied.
let swayedFor = "";
let saidFor = "";
let written = ""; // The words in the bubble.
let configError = "";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const text = (err: unknown) => (err instanceof Error ? err.message : `${err}`);

// ---- DOM

/** A redraw would close the list of a select in use. */
function inUse(box: HTMLElement): boolean {
  const active = document.activeElement;
  return active instanceof HTMLSelectElement && box.contains(active);
}

function panel(id: string, content: Html): void {
  if (!inUse($(id))) put($(id), content);
}

/** The banner, and no actions while the daemon is away. */
function status(): void {
  const time = new Date(readAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const since = readAt ? ` Showing data from ${time}.` : "";
  const away = `Cannot reach Holk.${since} Check that \`holk start\` runs.`;
  $("banner").textContent = [dash.online ? configError : away, saveError]
    .filter(Boolean)
    .join(" ");
  for (const el of document.querySelectorAll<HTMLButtonElement>(
    "button, select, #foot input",
  )) {
    if (!dash.online && !el.disabled) {
      el.disabled = true;
      el.dataset.offline = "";
    } else if (dash.online && el.dataset.offline !== undefined) {
      el.disabled = false;
      delete el.dataset.offline;
    }
  }
}

function drawGuide(): void {
  const { config } = dash;
  // Box, words and answers stay together, so they never name different rows.
  if (inUse($("answers"))) return;
  const say = dashboardSay(dash);
  const view = guideView(say, config);
  const row = bubbleRow(dash);

  const box = $("box");
  const swayKey = `${row?.id} ${Boolean(dash.done)}`;
  const moved = swayKey !== swayedFor;
  swayedFor = swayKey;
  const before = box.querySelector(".house");
  if (moved) fresh(box); // A new element sways, even if it looks the same.
  put(box, view.box);
  const house = box.querySelector<HTMLElement>(".house");
  // Redrawn for the same row: stay still.
  if (!moved && house !== before) house?.style.setProperty("animation", "none");

  // Only with new words: a second draw must not mute them before they are read.
  if (view.words.text !== written) {
    written = view.words.text;
    // For the same row, new words are only a new time.
    const sayKey = row
      ? `${row.id} ${isNews(row) ? row.read : row.state} ${row.projectId} ${Boolean(dash.done)}`
      : written;
    $("say").setAttribute("aria-live", sayKey === saidFor ? "off" : "polite");
    if (written) saidFor = sayKey;
    put($("say"), view.words);
  }
  put($("answers"), view.answers);
  ($("say").parentElement as HTMLElement).hidden = !config || !say.words;
}

function draw(): void {
  dash.now = Date.now();
  if (bubbleRow(dash)?.id !== copyFor) dash.copy = "";
  panel("needs", needsView(dash));
  panel("sessions", sessionsView(dash));
  panel("usage", usageView(dash));
  drawGuide();
  put($("foot"), footView(dash.config));
  document.body.classList.toggle("noowl", dash.config?.mascot === false);
  const n = queue(dash).length;
  document.title = n ? `(${n}) Holk` : "Holk";
  status();
}

// ---- Data

/** One read at a time. A caller during a read gets that one. */
function read(): Promise<void> {
  if (!reading && !document.hidden)
    reading = readNow().finally(() => {
      reading = null;
    });
  return reading ?? Promise.resolve();
}

async function readNow(): Promise<void> {
  const savesBefore = saves;
  const [config, sessions, news] = await Promise.allSettled([
    getConfig(),
    getSessions(Date.now() - 86_400_000),
    getNews(),
  ]);
  const errors = [config, sessions, news].flatMap((r) =>
    r.status === "rejected" ? [r.reason] : [],
  );
  const bug = errors.find((err) => !(err instanceof ApiError));
  if (bug) throw bug;
  dash.online = !errors.some((err: ApiError) => err.status === 0);
  // New data must not swap the row in the bubble. `done` has picked its own.
  if (!returned && !dash.done) dash.picked = bubbleRow(dash)?.id ?? null;
  returned = false;
  // A read that was on its way during a save or a mark has the old value.
  if (news.status === "fulfilled" && saves === savesBefore) {
    dash.news = news.value.items;
    dash.failedRepos = news.value.failedRepos;
  }
  if (config.status === "fulfilled" && saves === savesBefore)
    dash.config = config.value;
  if (sessions.status === "fulfilled") {
    dash.sessions = sessions.value;
    readAt = Date.now();
  }
  if (dash.online) {
    dash.sessionsError =
      sessions.status === "rejected" ? text(sessions.reason) : "";
    dash.newsError = news.status === "rejected" ? text(news.reason) : "";
    // The config has no section of its own, so the banner says it.
    configError =
      config.status === "rejected"
        ? `Could not load config: ${text(config.reason)}`
        : "";
  }
  draw();
  if (!dash.usage) void readUsage(); // The first one had no config to wait for.
}

/** A loop of its own: a slow reply never delays the sessions. */
async function readUsage(): Promise<void> {
  if (readingUsage || document.hidden || !dash.config) return;
  readingUsage = true;
  const days = dash.days;
  try {
    const from = rangeStart(days, Date.now());
    const reads = [
      getUsage(from, "client"),
      getUsage(from, "project"),
      getUsage(from, "ticket"),
      getSessions(from),
    ] as const;
    // All of them end before the next read may start.
    await Promise.allSettled(reads);
    const [clients, projects, tickets, sessions] = await Promise.all(reads);
    if (days === dash.days) {
      dash.usage = buildUsage(
        dash.config,
        clients,
        projects,
        tickets,
        sessions,
      );
      dash.usageError = "";
    }
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    // The sessions loop reports a daemon that is away.
    if (err.status !== 0 && days === dash.days) dash.usageError = err.message;
  } finally {
    readingUsage = false;
  }
  // The range changed during the read: drop the reply and read the new one.
  if (days !== dash.days) return readUsage();
  draw();
}

function setDays(days: Days): void {
  if (days === dash.days) return;
  dash.days = days;
  try {
    localStorage.setItem("days", `${days}`);
  } catch {
    // Blocked storage: the range lasts until a reload.
  }
  // Figures of the old range must not show under the new one.
  dash.usage = null;
  dash.usageError = "";
  draw();
  void readUsage();
}

async function copyPath(): Promise<void> {
  const row = bubbleRow(dash);
  if (!row || isNews(row) || !row.path) return;
  let copy: Dash["copy"] = "copied";
  try {
    await navigator.clipboard.writeText(row.path);
  } catch {
    copy = "failed";
  }
  copyFor = row.id; // `draw` drops the state if the bubble has moved on.
  dash.copy = copy;
  draw();
}

async function assign(select: HTMLSelectElement): Promise<void> {
  const path = select.name.slice("assign:".length);
  const projectId = select.value;
  if (!projectId) return;
  saveError = "";
  try {
    const reply = await assignPath(path, projectId);
    saves++; // The config has a new rule.
    select.blur(); // A list in use stops the redraw.
    await reading; // A read on its way has the old sessions.
    await read();
    dash.picked = dash.sessions?.find((s) => s.path === path)?.id ?? null;
    dash.done = {
      directory: path,
      project:
        dash.config?.projects.find((p) => p.id === projectId)?.name ??
        projectId,
      pulls: reply.repo !== null,
    };
    void readUsage();
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    select.value = ""; // The same choice must work again.
    saveError = `Could not assign: ${err.message}`;
  }
  draw();
}

async function markItem(id: string): Promise<void> {
  if (!dash.news.some((n) => n.id === id && !n.read)) return;
  // Before the item is read: after that it is not in the queue.
  const next = nextRow(queue(dash), id);
  saveError = "";
  try {
    await markRead(id);
    saves++; // A read on its way has it unread.
    if (bubbleRow(dash)?.id === id) {
      dash.picked = next?.id ?? null;
      dash.done = null;
    }
    dash.news = dash.news.map((n) => (n.id === id ? { ...n, read: true } : n));
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    saveError = `Could not mark as read: ${err.message}`;
  }
  draw();
}

function poll(): void {
  void read();
  void readUsage();
}

async function setMascot(box: HTMLInputElement): Promise<void> {
  const mascot = box.checked;
  saveError = "";
  try {
    await saveConfig({ mascot });
    saves++;
    if (dash.config) dash.config = { ...dash.config, mascot };
  } catch (err) {
    box.checked = !mascot;
    saveError = `Could not save: ${text(err)}`;
  }
  draw();
}

// ---- Events

document.addEventListener("change", (event) => {
  const field = event.target as HTMLInputElement;
  if (field.name === "mascot") void setMascot(field);
  if (field.name.startsWith("assign:"))
    void assign(event.target as HTMLSelectElement);
});

document.addEventListener("click", (event) => {
  const target = event.target as Element;
  const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
  // A title link still opens: nothing is prevented or redrawn before the reply.
  const read = target.closest<HTMLElement>("[data-read]")?.dataset.read;
  if (read !== undefined) return void markItem(read);
  if (act === "copy") return void copyPath();
  if (act?.startsWith("days:")) return setDays(parseDays(act.slice(5)));
  const picked =
    target.closest<HTMLElement>("[data-pick]")?.dataset.pick ??
    (target.closest("a, button, input, select, label, summary")
      ? undefined
      : target.closest<HTMLElement>("[data-row]")?.dataset.row);
  if (picked === undefined) return;
  dash.picked = picked;
  dash.done = null;
  draw();
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  dash.picked = null;
  dash.done = null;
  returned = true;
  draw();
  poll();
});

setInterval(poll, 2000);

draw();
poll();
