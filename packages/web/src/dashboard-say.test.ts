import { describe, expect, it } from "vitest";
import type { Config, NewsItem, Session } from "./api.js";
import type { Dash } from "./dashboard-model.js";
import { dashboardSay } from "./dashboard-say.js";
import { guideView } from "./guide.js";
import { ignoreButton } from "./html.js";

const MIN = 60_000;
const now = 100 * MIN;

const session = (id: string, more: Partial<Session> = {}): Session => ({
  id,
  state: "waiting",
  path: `/w/${id}`,
  branch: null,
  clientId: "a",
  projectId: "p1",
  ticket: null,
  firstTime: 0,
  lastTime: now - 19 * MIN,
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
  clients: [{ id: "a", name: "Acme", color: "Red" }],
  projects: [
    { id: "p1", clientId: "a", name: "Shop" },
    { id: "p2", clientId: "a", name: "Portal", color: "Blue" },
  ],
};

const loose = { clientId: null, projectId: null };

const dash = (more: Partial<Dash> = {}): Dash => ({
  news: [],
  newsError: "",
  failedRepos: [],
  now,
  online: true,
  config,
  sessions: [session("s1")],
  sessionsError: "",
  usage: null,
  usageError: "",
  days: 1,
  picked: null,
  done: null,
  copy: "",
  ...more,
});

const of = (more: Partial<Session>) =>
  dashboardSay(dash({ sessions: [session("s1", more)], picked: "s1" }));

describe("dashboardSay about a row", () => {
  it.each([
    [{}, "Shop has waited for you for 19 min.", "tilt", "Red", 1],
    [
      { projectId: "p2" },
      "Portal has waited for you for 19 min.",
      "tilt",
      "Blue",
      1,
    ],
    [{ ...loose }, "s1 has waited 19 min. Which project is it?", "tilt", "", 1],
    [
      { state: "running" },
      "Shop is working. Nothing for you to do.",
      "calm",
      "Red",
      0,
    ],
    [{ state: "idle" }, "Shop has been idle for 19 min.", "calm", "Red", 0],
    [{ state: "ended" }, "Shop ended 19 min ago.", "calm", "Red", 0],
    [
      { state: "ended", lastTime: now },
      "Shop ended 0 min ago.",
      "calm",
      "Red",
      0,
    ],
    [{ state: "unknown" }, "The state of Shop is unknown.", "calm", "Red", 0],
  ] as const)("says %j", (more, words, pose, color, count) => {
    expect(of(more)).toMatchObject({ words, pose, color, count });
  });

  it("names no duration for a wait under a minute", () => {
    const lastTime = now - 59_000;
    expect(of({ lastTime }).words).toBe("Shop is waiting for you.");
    expect(of({ ...loose, lastTime }).words).toBe(
      "s1 is waiting. Which project is it?",
    );
  });
});

const copy =
  '<button type="button" class="button" data-act="copy">Copy path</button>';

describe("actions", () => {
  it("gives an unassigned row the assign list, then Ignore", () => {
    const { text } = of(loose).actions;
    expect(text).toContain('<select name="assign:/w/s1"');
    expect(text).toContain(`</select>${ignoreButton("/w/s1", true).text}`);
    expect(text).not.toContain('data-act="copy"');
    expect(text).toContain('<span class="sr"> /w/s1</span>');
  });

  it("disables Ignore while offline", () => {
    const say = dashboardSay(
      dash({ online: false, sessions: [session("s1", loose)] }),
    );
    expect(say.actions.text).toContain('data-act="ignore:/w/s1" disabled>');
  });

  it("gives an assigned row no Ignore", () => {
    expect(of({}).actions.text).not.toContain("ignore");
  });

  it.each([
    ["", copy],
    ["copied", `${copy}<span>Copied</span>`],
    ["failed", `${copy}<span>Could not copy the path.</span>`],
  ] as const)("copies the path, state %j", (state, text) => {
    expect(dashboardSay(dash({ copy: state })).actions.text).toBe(text);
  });

  it.each([[{ path: null }], [{ path: null, ...loose }]])(
    "has no action without a path: %j",
    (more) => {
      expect(of(more).actions.text).toBe("");
    },
  );
});

describe("Next", () => {
  const sessions = [
    session("late", { lastTime: 2 }),
    session("run", { state: "running" }),
    session("early", { lastTime: 1 }),
  ];
  const next = (id: string, label: string) =>
    `<button type="button" class="button plain" data-pick="${id}">${label}</button>`;

  it.each([
    [null, next("late", "Next 1 of 2")],
    ["late", next("early", "Next 2 of 2")],
    ["run", next("early", "Next")],
  ])("follows the actions when %j is picked", (picked, button) => {
    const { text } = dashboardSay(dash({ sessions, picked })).actions;
    expect(text).toBe(`${copy}${button}`);
  });

  it("is absent with nothing else to show", () => {
    expect(of({}).actions.text).toBe(copy);
  });
});

describe("after an assign", () => {
  const done = { directory: "/w/csv", project: "Shop", pulls: true };

  it.each([
    [true, "Done. csv now belongs to Shop."],
    [
      false,
      "Done. csv now belongs to Shop. I can't read pull requests there, so I only count your AI use.",
    ],
  ])("says so, pulls %j", (pulls, words) => {
    const say = dashboardSay(dash({ done: { ...done, pulls } }));
    expect(say).toMatchObject({ words, pose: "happy", count: 1 });
    expect(say.actions.text).toBe("");
  });
});

describe("after an ignore", () => {
  const done = { directory: "/w/csv", ignored: true } as const;
  const words =
    "Done. I no longer show or count csv. You can undo this on Clients & projects.";

  it("says so, with Next to the first in the queue", () => {
    const say = dashboardSay(dash({ done }));
    expect(say).toMatchObject({ words, pose: "calm", color: "", count: 1 });
    expect(say.actions.text).toBe(
      '<button type="button" class="button plain" data-pick="s1">Next</button>',
    );
  });

  it("closes its eyes with an empty queue", () => {
    expect(dashboardSay(dash({ done, sessions: [] })).pose).toBe("asleep");
  });

  it("has no action with an empty queue", () => {
    const say = dashboardSay(dash({ done, sessions: [] }));
    expect(say.words).toBe(words);
    expect(say.actions.text).toBe("");
  });
});

describe("with no row", () => {
  const busy = session("r", { state: "running" });

  it.each([
    [[], "Nothing needs you. 0 sessions are working."],
    [[busy], "Nothing needs you. 1 session is working."],
    [
      [busy, session("q", { state: "running" })],
      "Nothing needs you. 2 sessions are working.",
    ],
  ])("rests (%#)", (sessions, words) => {
    const say = dashboardSay(dash({ sessions }));
    expect(say).toMatchObject({ words, pose: "asleep", color: "", count: 0 });
    expect(say.actions.text).toBe("");
  });

  it("greets without projects", () => {
    const say = dashboardSay(
      dash({ sessions: [], config: { ...config, projects: [] } }),
    );
    expect(say.words).toBe(
      "Hi, I'm Pellet. Pick a folder, and I'll read the project from its git remote.",
    );
    expect(say.actions.text).toBe(
      '<a class="button" href="clients.html#add">Add your first project</a>',
    );
  });

  it.each<Partial<Dash>>([
    { sessions: [], sessionsError: "boom" },
    { sessions: null },
    { sessions: null, sessionsError: "boom" },
    { sessions: [], config: null },
  ])("says nothing it does not know: %j", (more) => {
    expect(dashboardSay(dash(more)).words).toBe("");
  });

  it("does not say nothing needs you when news failed", () => {
    const say = dashboardSay(dash({ sessions: [], newsError: "boom" }));
    expect(say.words).toBe("");
  });

  it("talks about the first waiting row when the picked one is gone", () => {
    expect(dashboardSay(dash({ picked: "gone" })).words).toBe(
      "Shop has waited for you for 19 min.",
    );
  });
});

describe("review findings", () => {
  const bare = { ...config, projects: [] };

  it("greets on a new install while a session waits", () => {
    const sessions = [session("s1", loose)];
    const say = dashboardSay(dash({ config: bare, sessions, picked: "s1" }));
    expect(say).toMatchObject({ pose: "calm", color: "", count: 1 });
    expect(say.words).toMatch(/^Hi, I'm Pellet\./);
    expect(say.actions.text).toContain("Add your first project");
    expect(say.actions.text).not.toContain("<button");
  });

  it.each([
    ["s1", "Red"],
    ["gone", ""],
    [null, ""],
  ])("paints done from the picked row %j", (picked, color) => {
    const done = { directory: "/w/s1", project: "Shop", pulls: true };
    expect(dashboardSay(dash({ done, picked })).color).toBe(color);
  });
});

const item = (more: Partial<NewsItem> = {}): NewsItem => ({
  id: "n1",
  kind: "pr.comment",
  time: 0,
  title: "Fix",
  author: "Ann",
  url: "https://dev.azure.com/o",
  repo: "o/p/r",
  clientId: "a",
  projectId: "p1",
  read: false,
  ...more,
});

const about = (more: Partial<NewsItem>, rest: Partial<Dash> = {}) =>
  dashboardSay(
    dash({ sessions: [], news: [item(more)], picked: "n1", ...rest }),
  );

const open = (read = ' data-read="n1"') =>
  `<a class="button" href="https://dev.azure.com/o" target="_blank" rel="noopener noreferrer"${read}>Open pull request</a>`;
const mark = (off = "") =>
  `<button type="button" class="button plain" data-act="read" data-read="n1"${off}>Mark read</button>`;

describe("about a pull request item", () => {
  it.each<[Partial<NewsItem>, string]>([
    [{ kind: "pr.review_requested" }, "Ann wants your review of “Fix”."],
    [{}, "Ann commented on “Fix”."],
    [{ kind: "pr.reply" }, "Ann replied to you on “Fix”."],
    [{ kind: "pr.mention" }, "Ann mentioned you in “Fix”."],
    [{ kind: "pr.vote", vote: "approved" }, "Ann approved “Fix”."],
    [{ kind: "pr.vote", vote: "rejected" }, "Ann rejected “Fix”."],
  ])("says %j", (more, words) => {
    expect(about(more).words).toBe(words);
  });

  it.each<[Partial<NewsItem>, string]>([
    [{ kind: "pr.vote", vote: "approved" }, "happy"],
    [{ kind: "pr.vote", vote: "approved", read: true }, "happy"],
    [{ kind: "pr.vote", vote: "rejected" }, "tilt"],
    [{}, "tilt"],
    [{ read: true }, "calm"],
  ])("poses for %j in the project color", (more, pose) => {
    expect(about({ ...more, projectId: "p2" })).toMatchObject({
      pose,
      color: "Blue",
    });
  });

  it("offers to open and to mark an unread item", () => {
    expect(about({}).actions.text).toBe(`${open()}${mark()}`);
  });

  it("offers only to open a read item", () => {
    expect(about({ read: true }).actions.text).toBe(open(""));
  });

  it("makes no link from an unsafe URL", () => {
    const url = "javascript:alert(1)";
    expect(about({ url }).actions.text).toBe(mark());
  });

  it("disables only Mark read when offline", () => {
    const say = about({}, { online: false });
    expect(say.actions.text).toBe(`${open()}${mark(" disabled")}`);
  });

  it("counts and steps through the whole queue", () => {
    const sessions = [session("s1")];
    const say = about({}, { sessions });
    expect(say.count).toBe(2);
    expect(say.actions.text).toContain('data-pick="s1">Next 2 of 2<');
    const first = about({}, { sessions, picked: null });
    expect(first.actions.text).toContain('data-pick="n1">Next 1 of 2<');
  });

  it("shows a title and an author as text", () => {
    const say = about({ title: '<b>"&', author: "<i>" });
    expect(guideView(say, config).words.text).toBe(
      "&#60;i&#62; commented on “&#60;b&#62;&#34;&#38;”.",
    );
  });
});

describe("offline", () => {
  const two = [session("s1"), session("s2")];

  it("is calm with every button disabled", () => {
    const say = dashboardSay(dash({ online: false, sessions: two }));
    expect(say.pose).toBe("calm");
    expect(say.actions.text.match(/<button[^>]* disabled>/g)).toHaveLength(2);
  });

  it("disables the assign list", () => {
    const sessions = [session("s1", loose)];
    const say = dashboardSay(dash({ online: false, sessions }));
    expect(say.actions.text).toContain('<select name="assign:/w/s1" disabled ');
  });
});
