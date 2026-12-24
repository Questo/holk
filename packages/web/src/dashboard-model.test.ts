import { describe, expect, it } from "vitest";
import type { Config, Session } from "./api.js";
import {
  assignList,
  bubbleRow,
  type Dash,
  parseDays,
  rangeStart,
  title,
  waiting,
} from "./dashboard-model.js";

const session = (id: string, more: Partial<Session> = {}): Session => ({
  id,
  state: "waiting",
  path: null,
  branch: null,
  clientId: null,
  projectId: null,
  ticket: null,
  firstTime: 0,
  lastTime: 0,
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
  clients: [
    { id: "a", name: "Acme" },
    { id: "b", name: "Bolt" },
    { id: "c", name: "Empty" },
  ],
  projects: [
    { id: "p1", clientId: "b", name: "Portal" },
    { id: "p2", clientId: "a", name: "Shop" },
  ],
};

const sessions = [
  session("late", { lastTime: 20 }),
  session("run", { state: "running", lastTime: 1 }),
  session("early", { lastTime: 10 }),
];

const dash = (more: Partial<Dash>): Dash => ({
  now: 0,
  online: true,
  config,
  sessions,
  sessionsError: "",
  usage: null,
  usageError: "",
  days: 1,
  picked: null,
  done: null,
  copy: "",
  ...more,
});

describe("sessions", () => {
  it("lists the waiting ones, longest wait first", () => {
    expect(waiting(sessions).map((s) => s.id)).toEqual(["early", "late"]);
    expect(sessions[0]?.id).toBe("late");
  });

  it.each([
    ["run", "run"],
    ["late", "late"],
    ["gone", "early"],
    [null, "early"],
  ])("puts %j in the bubble as %s", (picked, id) => {
    expect(bubbleRow(dash({ picked }))?.id).toBe(id);
  });

  it("has no bubble row without a waiting session", () => {
    expect(bubbleRow(dash({ sessions: [] }))).toBeNull();
    expect(bubbleRow(dash({ sessions: null }))).toBeNull();
  });

  it.each([
    [{ projectId: "p2", path: "/x/y" }, "Shop"],
    [{ projectId: "gone", path: "/x/y/" }, "y"],
    [{ path: "C:\\work\\web" }, "web"],
    [{}, "Unknown directory"],
    [{ path: "" }, "Unknown directory"],
  ])("titles %j as %s", (more, text) => {
    expect(title(session("s", more), config)).toBe(text);
  });

  it("titles by folder while the config loads", () => {
    expect(title(session("s", { projectId: "p2", path: "/x/y" }), null)).toBe(
      "y",
    );
  });
});

describe("usage range", () => {
  it.each([
    ["1", 1],
    ["7", 7],
    ["30", 30],
    [null, 1],
    ["", 1],
    ["99", 1],
  ])("parses %j as %d days", (text, days) => {
    expect(parseDays(text)).toBe(days);
  });

  // Local dates, so the test holds in every time zone and across clock changes.
  const now = new Date(2026, 3, 2, 15, 30).getTime();
  it.each([
    [1, new Date(2026, 3, 2)],
    [7, new Date(2026, 2, 27)],
    [30, new Date(2026, 2, 4)],
  ] as const)("starts %d days at local midnight", (days, start) => {
    expect(rangeStart(days, now)).toBe(start.getTime());
  });
});

describe("assignList", () => {
  it("offers the projects, grouped by client", () => {
    expect(assignList(config, "/x").text).toBe(
      '<select name="assign:/x" aria-label="Assign /x to a project"><option value="">Assign to project</option><optgroup label="Acme"><option value="p2">Shop</option></optgroup><optgroup label="Bolt"><option value="p1">Portal</option></optgroup></select>',
    );
  });

  it("links to the first project when there is none", () => {
    expect(assignList({ ...config, projects: [] }, "/x").text).toBe(
      '<a class="link" href="clients.html#add">Add your first project</a>',
    );
  });

  it("escapes names and paths", () => {
    const bad = '<"&';
    const { text } = assignList(
      {
        mascot: true,
        clients: [{ id: "a", name: bad }],
        projects: [{ id: bad, clientId: "a", name: bad }],
      },
      bad,
    );
    expect(text).not.toContain(bad);
    expect(text).toContain('name="assign:&#60;&#34;&#38;"');
    expect(text).toContain('label="&#60;&#34;&#38;"');
    expect(text).toContain(
      '<option value="&#60;&#34;&#38;">&#60;&#34;&#38;</option>',
    );
  });
});
