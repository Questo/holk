import { describe, expect, it } from "vitest";
import type { Config, Session } from "./api.js";
import type { Dash } from "./dashboard-model.js";
import { needsView } from "./needs-view.js";

const MIN = 60_000;
const NOW = 1_800_000_000_000;

const session = (id: string, more: Partial<Session> = {}): Session => ({
  id,
  state: "waiting",
  path: `/w/${id}`,
  branch: "main",
  clientId: null,
  projectId: null,
  ticket: null,
  firstTime: 0,
  lastTime: NOW - 8 * MIN,
  input: 0,
  output: 0,
  cacheWrite: 0,
  cacheRead: 0,
  cost: null,
  unpricedModels: [],
  activeMs: 0,
  ...more,
});

const config: Config = {
  mascot: true,
  clients: [{ id: "a", name: "Acme", color: "#2A6DA6" }],
  projects: [{ id: "p", clientId: "a", name: "Portal" }],
};

const view = (more: Partial<Dash> = {}) =>
  needsView({
    now: NOW,
    online: true,
    config,
    sessions: [],
    sessionsError: "",
    news: [],
    newsError: "",
    failedRepos: [],
    usage: null,
    usageError: "",
    days: 1,
    picked: null,
    done: null,
    copy: "",
    ...more,
  }).text;

const words = (markup: string) =>
  markup
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const h1 = (markup: string) =>
  words(markup.match(/<h1[^>]*>.*?<\/h1>/s)?.[0] ?? "");
const rows = (markup: string) => markup.match(/<li.*?<\/li>/gs) ?? [];

describe("needsView", () => {
  it("counts and lists the waiting sessions, longest wait first", () => {
    const text = view({
      sessions: [
        session("new"),
        session("busy", { state: "running" }),
        session("old", {
          clientId: "a",
          projectId: "p",
          branch: "feat/x",
          lastTime: NOW - 19 * MIN,
        }),
      ],
    });
    expect(h1(text)).toBe("2 things need you");
    const [first, second] = rows(text);
    expect(rows(text)).toHaveLength(2);
    expect(words(first ?? "")).toBe("Portal Acme Waiting feat/x /w/old 19 min");
    expect(first).toContain('class="box lit" data-paint="#2A6DA6"');
    expect(first).toContain('data-row="old"');
    expect(first).toContain('data-pick="old"');
    expect(first).toContain('aria-current="true"');
    expect(words(second ?? "")).toBe(
      "new Unassigned Waiting main /w/new 8 min",
    );
    expect(second).toContain('class="box lit"');
    expect(second).not.toContain("data-paint");
    expect(second).not.toContain("aria-current");
  });

  it("paints the box with the project color over the client color", () => {
    const text = view({
      config: {
        ...config,
        projects: [
          { id: "p", clientId: "a", name: "Portal", color: "#B0413E" },
        ],
      },
      sessions: [session("s", { clientId: "a", projectId: "p" })],
    });
    expect(text).toContain('data-paint="#B0413E"');
  });

  it("says all is quiet when no session waits", () => {
    const text = view({ sessions: [session("r", { state: "running" })] });
    expect(h1(text)).toBe("All quiet");
    expect(words(text)).toBe("All quiet No session waits for you.");
  });

  it("asks for the first project, with waiting sessions below", () => {
    const none = { ...config, projects: [] };
    const empty = view({ config: none });
    expect(words(empty)).toBe(
      "No projects yet Your AI sessions show up here after you add a project. Add your first project",
    );
    expect(empty).toMatch(/<a[^>]*href="clients.html#add"/);
    const busy = view({ config: none, sessions: [session("s")] });
    expect(h1(busy)).toBe("No projects yet");
    expect(rows(busy)).toHaveLength(1);
    expect(busy.indexOf("<li")).toBeGreaterThan(busy.indexOf("clients.html"));
  });

  it.each([{ sessions: null }, { config: null }])(
    "shows blank rows while loading %j",
    (more) => {
      const text = view(more);
      expect(words(text)).toBe("Looking...");
      expect(h1(text)).toBe("Looking...");
      expect(rows(text)).toHaveLength(3);
    },
  );

  it.each([
    { sessions: [] },
    { sessions: null },
    { sessions: null, config: null },
  ])("shows the sessions error, never All quiet, with %j", (more) => {
    const text = view({ ...more, sessionsError: "<boom>" });
    expect(words(text)).toBe("Could not load sessions: &#60;boom&#62;");
    expect(h1(text)).toBe("Could not load sessions: &#60;boom&#62;");
  });

  it("shows the sessions error beside the last rows", () => {
    const text = view({ sessions: [session("s")], sessionsError: "boom" });
    expect(h1(text)).toBe("1 thing needs you");
    expect(words(text)).toContain("Could not load sessions: boom");
    expect(rows(text)).toHaveLength(1);
  });

  it("renders a session without path or branch, and escapes", () => {
    const bare = view({
      sessions: [session("s", { path: null, branch: null })],
    });
    expect(words(rows(bare)[0] ?? "")).toBe(
      "Unknown directory Unassigned Waiting 8 min",
    );
    const bad = view({
      config: {
        mascot: true,
        clients: [{ id: "a", name: "<c>" }],
        projects: [{ id: "p", clientId: "a", name: "<p>x" }],
      },
      sessions: [
        session('"s', {
          clientId: "a",
          projectId: "p",
          path: "/<d>",
          branch: "<b>x",
        }),
      ],
    });
    for (const raw of ["<c>", "<p>x", "<d>", "<b>x", '""s'])
      expect(bad).not.toContain(raw);
  });

  it("says one thing needs you", () => {
    expect(h1(view({ sessions: [session("s")] }))).toBe("1 thing needs you");
  });
});
