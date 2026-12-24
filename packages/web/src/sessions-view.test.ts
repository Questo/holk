import { describe, expect, it } from "vitest";
import type { Config, Session } from "./api.js";
import type { Dash } from "./dashboard-model.js";
import { sessionsView } from "./sessions-view.js";

const session = (id: string, more: Partial<Session> = {}): Session => ({
  id,
  state: "running",
  path: `/w/${id}`,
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
  cost: 0,
  unpricedModels: [],
  activeMs: 0,
  ...more,
});

const config: Config = {
  mascot: true,
  clients: [{ id: "a", name: "Acme", color: "#2A6DA6" }],
  projects: [
    { id: "p1", clientId: "a", name: "Zulu" },
    { id: "p2", clientId: "a", name: "Alpha", color: "#B23A2B" },
  ],
};

const view = (sessions: Session[] | null, more: Partial<Dash> = {}): string =>
  sessionsView({
    now: 600_000,
    online: true,
    config,
    sessions,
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

const rows = (text: string): string[] =>
  [...text.matchAll(/data-row="([^"]*)"/g)].map((m) => m[1] as string);

describe("sessionsView", () => {
  it("lists working, idle, unknown, each by project name then directory", () => {
    const text = view([
      session("unknown", { state: "unknown" }),
      session("idle", { state: "idle" }),
      session("zulu", { projectId: "p1" }),
      session("alpha-b", { projectId: "p2" }),
      session("alpha-a", { projectId: "p2", path: "/a/x" }),
      session("waiting", { state: "waiting" }),
    ]);
    expect(text).toContain(
      "<h2>Sessions <small>3 working, 1 idle</small></h2>",
    );
    expect(rows(text)).toEqual([
      "alpha-a",
      "alpha-b",
      "zulu",
      "idle",
      "unknown",
    ]);
  });

  it("shows each field of a row and the totals note", () => {
    const text = view(
      [
        session("s1", {
          projectId: "p2",
          clientId: "a",
          ticket: "HK-1",
          input: 1000,
          output: 200,
          cacheWrite: 30,
          cacheRead: 4,
          cost: 1.5,
          lastTime: 0,
        }),
        session("s2", { state: "idle", path: "/w/<shop>" }),
      ],
      { picked: "s2" },
    );
    expect(text).toContain('<svg class="box eyes" data-paint="#B23A2B"');
    expect(text).toContain(
      '<button type="button" class="name" data-pick="s1">Alpha</button> <span class="soft">Acme</span></span><span>Working</span><span class="ticket">HK-1</span><span class="num">1.2k</span><span class="num">$1.50</span><time>10 min</time></li>',
    );
    expect(text).toContain('<svg class="box dark" viewBox');
    expect(text).toContain('data-row="s2" aria-current="true"');
    expect(text).toContain(
      '>&#60;shop&#62;</button> <span class="soft">Unassigned</span>',
    );
    expect(text).toContain('<span class="soft">No ticket</span>');
    expect(text).toContain("Tokens and cost: last 24 hours");
  });

  it("puts ended sessions in a disclosure, left out when there are none", () => {
    const text = view([session("run"), session("old", { state: "ended" })]);
    const [open, ended = ""] = text.split("<details");
    expect(rows(open as string)).toEqual(["run"]);
    expect(ended).toContain(
      ' data-key="ended"><summary>Ended in the last 24 hours (1)</summary>',
    );
    expect(ended).toContain('<svg class="box boarded"');
    expect(rows(ended as string)).toEqual(["old"]);
    expect(view([session("run")])).not.toContain("<details");
  });

  it("says when there are no sessions", () => {
    const text = view([]);
    expect(text).toContain("No sessions in the last 24 hours.");
    expect(text).not.toContain("Tokens and cost");
    expect(view([session("w", { state: "waiting" })])).not.toContain(
      "No sessions",
    );
  });

  it("shows 3 blank rows while loading", () => {
    const text = view(null);
    expect(text).toContain("<h2>Sessions</h2>");
    expect(text.match(/class="line blank"/g)).toHaveLength(3);
    expect(text).not.toContain("No sessions");
  });

  it("shows the load error, escaped, and keeps the last rows", () => {
    const failed = { sessionsError: "<500>" };
    const message = "Could not load sessions: &#60;500&#62;";
    const empty = view(null, failed);
    expect(empty).toContain(message);
    expect(empty).not.toContain("blank");
    expect(view([], failed)).not.toContain("No sessions");
    const stale = view([session("run")], failed);
    expect(stale).toContain(message);
    expect(rows(stale)).toEqual(["run"]);
  });

  it('shows "no price" for a null cost', () => {
    expect(view([session("s", { cost: null })])).toContain(
      '<span class="num">no price</span>',
    );
  });
});
