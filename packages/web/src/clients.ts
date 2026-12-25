// The entry of clients.html. Only entries and `dom.ts` may touch `document`.

import { ApiError, getConfig, getSessions, saveConfig } from "./api.js";
import { clientForm } from "./client-form.js";
import { fresh, put, quoted, setPaint } from "./dom.js";
import { folderStep } from "./folder-step.js";
import { footView, guideView } from "./guide.js";
import { html } from "./html.js";
import { changeIgnore, focusAfter } from "./ignore.js";
import { listView, looseNow, staleFolders } from "./list.js";
import { listSay } from "./list-say.js";
import { editForm, projectForm } from "./project-form.js";
import type { Form, Say, State, Step } from "./screen.js";
import {
  looseFolders,
  parseRoute,
  type Route,
  routeRow,
  sessionsFrom,
} from "./state.js";

const UNREACHABLE = "Cannot reach Holk. Check that `holk start` runs.";
const LOADING: Say = {
  words: "",
  pose: "calm",
  color: "",
  count: 0,
  actions: html``,
};
const forms: Record<Exclude<Route["screen"], "list">, Form<unknown>> = {
  add: folderStep,
  project: projectForm,
  client: clientForm,
  edit: editForm,
};

type FormScreen = {
  name: "form";
  form: Form<unknown>;
  s: unknown;
  busy: boolean;
};
let screen: { name: "list" } | { name: "opening" } | FormScreen = {
  name: "list",
};
let state: State | null = null;
let route: Route = { screen: "list", arg: "" };
let turn = 0; // Goes up on navigation, so a late reply is dropped.
let online = true;
let readError = "";
let saveError = "";
let reads = 0;
let applied = 0;
let pending = 0;
let foldersFor: string | undefined; // The ignored list the folders were read for.

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const work = $("work");
const text = (err: unknown) => (err instanceof Error ? err.message : `${err}`);

// ---- DOM

/** The banner, and no actions while the daemon is away. */
function status(): void {
  $("banner").textContent = [online ? readError : UNREACHABLE, saveError]
    .filter(Boolean)
    .join(" ");
  for (const el of document.querySelectorAll<HTMLButtonElement>(
    "#work button, #work select, #answers button, #foot input",
  )) {
    if (!online && !el.disabled) {
      el.disabled = true;
      el.dataset.offline = "";
    } else if (online && el.dataset.offline !== undefined) {
      el.disabled = false;
      delete el.dataset.offline;
    }
  }
  for (const a of document.querySelectorAll(
    '#work a[href^="#"], #answers a[href^="#"]',
  ))
    a.ariaDisabled = online || a.getAttribute("href") === "#" ? null : "true";
}

function drawGuide(): void {
  const config = state?.config ?? null;
  const say =
    screen.name === "form"
      ? screen.form.say(screen.s)
      : state
        ? listSay(state)
        : LOADING;
  const view = guideView(say, config);
  put($("box"), view.box);
  put($("say"), view.words);
  put($("answers"), view.answers);
  put($("foot"), footView(config));
  ($("say").parentElement as HTMLElement).hidden = !config;
  document.body.classList.toggle("noowl", config?.mascot === false);
}

function draw(): void {
  if (state && screen.name === "list") put(work, listView(state));
  if (screen.name === "form")
    put(work, screen.form.view(screen.s, screen.busy));
  // An edit during a save would be lost when the reply replaces the state.
  work.inert = screen.name === "form" && screen.busy;
  drawGuide();
  status();
}

/** `name` is the `name` of any element. */
function focusName(name: string): void {
  const at = quoted("name", name);
  (
    document.querySelector<HTMLElement>(`${at}:checked`) ??
    document.querySelector<HTMLElement>(at)
  )?.focus();
}

function focusRow(key: string | null): boolean {
  const row = key ? work.querySelector(quoted("data-row", key)) : null;
  const el =
    row?.querySelector<HTMLElement>("[data-pick]") ??
    row?.querySelector<HTMLElement>("a, button");
  el?.focus();
  return Boolean(el);
}

// ---- Data

async function readSessions() {
  try {
    const sessions = await getSessions(sessionsFrom(Date.now()));
    return { sessions, folders: looseFolders(sessions), foldersError: "" };
  } catch (err) {
    return { foldersError: text(err) };
  }
}

/** `all` reads the sessions too. An older reply never replaces a newer one. */
async function read(all: boolean): Promise<void> {
  const mine = ++reads;
  pending++;
  try {
    const [config, found] = await Promise.all([
      getConfig(),
      all ? readSessions() : undefined,
    ]);
    if (mine < applied) return;
    applied = mine;
    online = true;
    readError = "";
    // A failed or dropped read leaves this behind, so the poll reads again.
    if (found?.folders) foldersFor = JSON.stringify(config.ignoredPaths ?? []);
    state = {
      sessions: [],
      folders: [],
      foldersError: "",
      picked: null,
      done: "",
      ...state,
      ...found,
      config,
      online,
    };
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    if (mine < applied) return;
    applied = mine;
    online = err.status !== 0;
    readError = err.message;
    if (state) state.online = online;
  } finally {
    pending--;
  }
}

/** A read never redraws a form. */
async function refresh(all: boolean): Promise<void> {
  const first = !state;
  await read(all);
  if (first && state) await navigate();
  else if (screen.name === "list") draw();
  else status();
}

// ---- Screens

function showList(from: string | null): void {
  const left = screen.name !== "list";
  screen = { name: "list" };
  if (left) fresh(work); // A new screen keeps nothing from the old one.
  draw();
  if (!left) return;
  if (!focusRow(from) && !focusRow(state?.picked ?? null))
    work.querySelector<HTMLElement>('[href="#add"]')?.focus();
}

function dropHash(): void {
  history.replaceState(null, "", location.pathname + location.search);
  route = parseRoute("");
}

async function navigate(): Promise<void> {
  if (!state) return;
  const mine = ++turn;
  const from = routeRow(route);
  route = parseRoute(location.hash);
  saveError = "";
  if (route.screen === "list") return showList(from);
  const form = forms[route.screen];
  screen = { name: "opening" };
  state.done = "";
  state.ignoreError = undefined;
  const step = await form.open(route.arg, state);
  if (mine !== turn) return;
  if (!step) {
    dropHash(); // The same link must work again.
    return showList(null);
  }
  screen = { name: "form", form, s: step.state, busy: false };
  fresh(work);
  window.scrollTo(0, 0);
  await apply(step, true);
}

async function apply(step: Step<unknown>, opened = false): Promise<void> {
  if (screen.name !== "form") return;
  screen.s = step.state;
  if (step.done) return saved(step.done);
  if (step.go !== undefined && step.go !== location.hash) {
    location.hash = step.go;
    return;
  }
  draw();
  if (step.focus) focusName(step.focus);
  else if (opened)
    work
      .querySelector<HTMLElement>("input:not([type=hidden]), select, textarea")
      ?.focus();
}

async function saved(done: NonNullable<Step<unknown>["done"]>): Promise<void> {
  const mine = ++turn;
  await read(true);
  if (!state || mine !== turn) return;
  state.done = done.message;
  state.picked = done.rowKey;
  state.doneKind = undefined;
  // Back must not return to the saved form.
  dropHash();
  showList(done.rowKey);
}

/** A save or a delete. `busy` is the form state to show meanwhile. */
async function send(
  task: (sent: FormScreen) => Promise<Step<unknown>>,
  busy?: unknown,
): Promise<void> {
  if (screen.name !== "form" || screen.busy || !online) return;
  const sent = screen;
  const mine = turn;
  sent.busy = true;
  if (busy) sent.s = busy;
  draw();
  const step = await task(sent).catch((err: unknown) => {
    sent.busy = false;
    draw();
    throw err;
  });
  // A saved form stays busy until the list takes its place.
  sent.busy = step.done !== undefined;
  // Left while saving: only the data is stale.
  if (mine !== turn) return refresh(true);
  await apply(step);
  // Disabling the button while busy dropped its focus.
  if (!step.done && !step.go && !step.focus)
    work.querySelector<HTMLElement>("button:not([type=button])")?.focus();
  // A failed save may mean that the daemon is away.
  if (!step.done) await refresh(false);
}

async function act(action: string): Promise<void> {
  if (screen.name !== "form" || screen.busy || !online) return;
  const step = screen.form.act(screen.s, action);
  const { confirm } = step;
  if (!confirm) return apply(step);
  // Cancel draws nothing, so focus stays on the button.
  if (window.confirm(confirm.ask)) await send(confirm.run, confirm.busy);
}

async function setMascot(box: HTMLInputElement): Promise<void> {
  const mascot = box.checked;
  saveError = "";
  try {
    await saveConfig({ mascot });
    applied = ++reads; // A read that is on its way has the old value.
    if (state) state.config = { ...state.config, mascot };
  } catch (err) {
    box.checked = !mascot;
    saveError = `Could not save: ${text(err)}`;
  }
  drawGuide();
  status();
}

let ignoring = false;

async function toggleIgnore(
  path: string,
  ignored: boolean,
  fromBubble: boolean,
): Promise<void> {
  if (ignoring || !online || !state) return;
  ignoring = true;
  const mine = turn;
  const shown = { ...state, folders: looseNow(state) };
  const focus = focusAfter(shown, path, ignored, fromBubble);
  try {
    const change = await changeIgnore(path, ignored);
    // A failure may mean that the daemon is away, so only the config is read.
    await read(!change.ignoreError);
    if (mine !== turn || screen.name !== "list") return;
    Object.assign(state, change);
    draw();
    if (change.ignoreError) return;
    const target = focus.next
      ? $("answers").querySelector<HTMLElement>("[data-pick]")
      : focus.act
        ? work.querySelector<HTMLElement>(quoted("data-act", focus.act))
        : null;
    if (target) target.focus();
    else if (!focusRow(focus.row ?? null))
      work.querySelector<HTMLElement>('[href="#add"]')?.focus();
  } finally {
    ignoring = false;
  }
}

// ---- Events

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const isChoice = (field: Field) =>
  field instanceof HTMLSelectElement ||
  field.type === "radio" ||
  field.type === "checkbox";

function edit(field: Field): boolean {
  if (screen.name !== "form" || !field.name || !work.contains(field))
    return false;
  const off =
    field instanceof HTMLInputElement &&
    field.type === "checkbox" &&
    !field.checked;
  const value = off ? "" : field.value;
  screen.s = screen.form.edit(screen.s, field.name, value);
  return true;
}

document.addEventListener("input", (event) => {
  const field = event.target as Field;
  if (isChoice(field) || !edit(field) || screen.name !== "form") return;
  for (const [id, content] of Object.entries(screen.form.live(screen.s))) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.innerHTML = content.text;
    setPaint(el);
  }
  drawGuide();
  status();
});

document.addEventListener("change", (event) => {
  const field = event.target as Field;
  if (field.name === "mascot" && $("foot").contains(field))
    void setMascot(field as HTMLInputElement);
  else if (isChoice(field) && edit(field)) draw();
});

document.addEventListener("click", (event) => {
  const target = event.target as Element;
  // "#" is Cancel: leaving is always allowed.
  if (!online && target.closest('a[href^="#"]:not([href="#"])'))
    return event.preventDefault();
  const action = target.closest<HTMLElement>("[data-act]")?.dataset.act;
  if (action !== undefined) {
    event.preventDefault();
    const [, verb, path] = /^(ignore|unignore):(.*)$/s.exec(action) ?? [];
    if (screen.name === "list" && path !== undefined)
      void toggleIgnore(path, verb === "ignore", $("answers").contains(target));
    else void act(action);
    return;
  }
  if (screen.name !== "list" || !state) return;
  const picked =
    target.closest<HTMLElement>("[data-pick]")?.dataset.pick ??
    (target.closest("a, button, input, select, label")
      ? undefined
      : target.closest<HTMLElement>("[data-row]")?.dataset.row);
  if (picked === undefined) return;
  state.picked = picked;
  state.done = "";
  draw();
});

document.addEventListener("submit", (event) => {
  event.preventDefault();
  void send((sent) => sent.form.submit(sent.s));
});

window.addEventListener("hashchange", () => void navigate());

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh(true);
});

setInterval(() => {
  // On a form, only look for the daemon to come back.
  if (document.hidden || pending || (screen.name !== "list" && online)) return;
  void refresh(!state || !online || staleFolders(foldersFor, state.config));
}, 2000);

drawGuide();
void refresh(true);
