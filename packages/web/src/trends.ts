// The entry of the Trends page. Only entries and `dom.ts` may touch `document`.

import { ApiError } from "./api.js";
import { put } from "./dom.js";
import { loadTrends, type Measure, type Range } from "./trends-data.js";
import { type PageState, trendsView } from "./trends-view.js";

/** The last bucket: today, or this week. */
const current = (range: Range) => (range === "days" ? 29 : 11);

/** Blocked or unreadable storage gives 30 days. */
function storedRange(): Range {
  try {
    return localStorage.getItem("trendsRange") === "weeks" ? "weeks" : "days";
  } catch {
    return "days";
  }
}

const range = storedRange();
const state: PageState = {
  range,
  measure: "cost",
  picked: current(range),
  trends: null,
  progress: null,
  error: "",
};

let measure: Measure | null = null; // The user's choice.
let reads = 0; // Only the newest read may write.
let readAt = 0; // When the figures on the page were read.
let offline = false;

const $ = (id: string) => document.getElementById(id) as HTMLElement;

function draw(): void {
  state.measure =
    measure ?? (state.trends?.now.cost === null ? "tokens" : "cost");
  for (const [id, content] of Object.entries(trendsView(state)))
    put($(id), content);
  const time = new Date(readAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const since = state.trends ? ` Showing data from ${time}.` : "";
  $("banner").textContent = offline
    ? `Cannot reach Holk.${since} Check that \`holk start\` runs.`
    : "";
}

async function read(): Promise<void> {
  const id = ++reads;
  const alive = () => id === reads;
  state.error = "";
  state.progress = null;
  draw();
  try {
    const trends = await loadTrends(
      state.range,
      Date.now(),
      (n, of) => {
        state.progress = { n, of };
        draw();
      },
      alive,
    );
    if (!trends) return;
    state.trends = trends;
    readAt = Date.now();
    offline = false;
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    offline = err.status === 0;
    // Data already shown stays while the daemon is away.
    if (!offline || !state.trends) state.error = err.message;
  }
  draw();
}

function setRange(next: Range): void {
  if (next === state.range) return;
  state.range = next;
  state.picked = current(next);
  // Figures of the old range must not show under the new one.
  state.trends = null;
  try {
    localStorage.setItem("trendsRange", next);
  } catch {
    // Blocked storage: the range lasts until a reload.
  }
  void read();
}

document.addEventListener("click", (event) => {
  const act = (event.target as Element).closest<HTMLElement>("[data-act]")
    ?.dataset.act;
  if (act === "retry") void read();
  if (act?.startsWith("range:")) setRange(act.slice(6) as Range);
  if (act?.startsWith("measure:")) {
    measure = act.slice(8) as Measure;
    draw();
  }
});

document.addEventListener("change", (event) => {
  const field = event.target as HTMLInputElement;
  if (field.name !== "bucket") return;
  state.picked = Number(field.value);
  draw();
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void read();
});

void read();
