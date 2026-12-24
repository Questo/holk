// Prototype only. The view state is in the URL, so each variant has its own link.
const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const osMode = matchMedia("(prefers-color-scheme: dark)").matches
  ? "night"
  : "day";
const mode = params.get("mode") ?? osMode;
const isEmpty = params.has("empty");
const isQuiet = params.has("quiet");
const hasMascot = !params.has("noowl");
document.documentElement.dataset.mode = mode;

if (isQuiet) {
  for (const s of sessions) if (s.state === "waiting") s.state = "running";
  for (const e of events) e.unread = false;
}

const STATES = {
  waiting: "Waiting for you",
  running: "Working",
  idle: "Idle",
  ended: "Ended",
};
// biome-ignore lint/style/useConst: app.js assigns it.
let clientFilter = "all";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const clientOf = (id) => clients.find((c) => c.id === id);
const projectOf = (id) => projects.find((p) => p.id === id);
const paint = (id) => (id ? `style="--paint:${clientOf(id).color}"` : "");
const tokens = (n) => `${(n / 1e6).toFixed(1)}M`;
const cost = (n) => (n === null ? "No price" : `$${n.toFixed(2)}`);
const since = (time) => {
  const m = Math.round((Date.now() - time) / min);
  if (m < 1) return "now";
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const visible = (row) =>
  clientFilter === "all" || (row.clientId ?? "none") === clientFilter;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const list = (cls, rows, fn) =>
  `<ul class="${cls}">${rows.map(fn).join("")}</ul>`;

function renderBar() {
  const link = (label, key, value, on) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(key);
    else next.set(key, value);
    return `<a href="?${next}" ${on ? 'aria-current="true"' : ""}>${label}</a>`;
  };
  $("bar").innerHTML = `<strong>Prototype</strong>
    <span>${link("Day", "mode", "day", mode === "day")}${link("Night", "mode", "night", mode === "night")}</span>
    <span>${link("With data", "empty", null, !isEmpty)}${link("New install", "empty", "1", isEmpty)}</span>
    <span>${link("Busy", "quiet", null, !isQuiet)}${link("All quiet", "quiet", "1", isQuiet)}</span>
    <span>${link("Owl on", "noowl", null, hasMascot)}${link("Owl off", "noowl", "1", !hasMascot)}</span>
    <details><summary>Needs SPEC change</summary><p>Read and unread state, "last looked", hushing the owl, and an endpoint for provider events do not exist yet.</p></details>`;
}
