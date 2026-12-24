import { describe, expect, it } from "vitest";
import type { Config, NewsItem, Session } from "./api.js";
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

const item = (id: string, more: Partial<NewsItem> = {}): NewsItem => ({
  id,
  kind: "pr.review_requested",
  time: NOW - 8 * MIN,
  title: `Title ${id}`,
  author: "Ann",
  url: `https://x/${id}`,
  repo: "o/p/r",
  clientId: "a",
  projectId: "p",
  read: false,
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
    expect(words(text)).toBe(
      "All quiet No session waits and no pull request item is unread.",
    );
  });

  it("asks for the first project, with waiting sessions below", () => {
    const none = { ...config, projects: [] };
    const empty = view({ config: none });
    expect(words(empty)).toBe(
      "No projects yet Your AI sessions and pull request news show up here after you add a project. Add your first project",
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
    expect(h1(view({ news: [item("1")] }))).toBe("1 thing needs you");
  });

  it("lists unread items after the waiting sessions, newest first", () => {
    const text = view({
      sessions: [session("s")],
      news: [
        item("1", { time: NOW - 30 * MIN }),
        item("2", { kind: "pr.mention", time: NOW - 5 * MIN }),
      ],
    });
    expect(h1(text)).toBe("3 things need you");
    const [first, second, third] = rows(text);
    expect(first).toContain('data-row="s"');
    expect(words(second ?? "")).toBe(
      "Portal Acme Mention Title 2 unread Ann 5 min",
    );
    expect(words(third ?? "")).toBe(
      "Portal Acme Review requested Title 1 unread Ann 30 min",
    );
    expect(second).toContain('class="box lit" data-paint="#2A6DA6"');
    expect(second).toContain('<span class="sr">unread</span>');
    expect(second).toMatch(/<b><a [^>]*>Title 2<\/a><\/b>/);
    expect(text).not.toContain("<details");
  });

  it.each([
    [{ kind: "pr.review_requested" }, "Review requested"],
    [{ kind: "pr.comment" }, "Comment on your PR"],
    [{ kind: "pr.reply" }, "Reply to you"],
    [{ kind: "pr.mention" }, "Mention"],
    [{ kind: "pr.vote", vote: "approved" }, "Approved"],
    [{ kind: "pr.vote", vote: "rejected" }, "Changes rejected"],
  ] as const)("names the kind of %j", (more, word) => {
    expect(words(view({ news: [item("1", more)] }))).toContain(word);
  });

  it("puts read items under Earlier news, closed, with a dark box", () => {
    const text = view({
      news: [
        item("1", { read: true, time: NOW - 30 * MIN }),
        item("2", { read: true }),
      ],
    });
    expect(h1(text)).toBe("All quiet");
    expect(text).toContain(
      '<details data-key="earlier"><summary>Earlier news (2)</summary>',
    );
    const [first, second] = rows(text.split("<details")[1] ?? "");
    expect(first).toContain("Title 2");
    expect(second).toContain("Title 1");
    expect(first).toContain('class="box" data-paint');
    expect(first).not.toContain("unread");
    expect(first).not.toContain("<b><a");
    expect(first).not.toContain("data-read");
  });

  it.each([false, true])("marks a row that can be picked, read %s", (read) => {
    const [row] = rows(view({ news: [item("7", { read })], picked: "7" }));
    expect(row).toContain('data-row="7" aria-current="true"');
    expect(row).toContain('data-pick="7">Portal</button>');
  });

  it("links the title, only over https", () => {
    const link =
      '<a href="https://x/1" target="_blank" rel="noopener noreferrer"';
    expect(view({ news: [item("1")] })).toContain(`${link} data-read="1">`);
    expect(view({ news: [item("1", { read: true })] })).toContain(`${link}>`);
    const bad = view({ news: [item("1", { url: "javascript:alert(1)" })] });
    expect(bad).not.toContain("<a ");
    expect(bad).not.toContain("javascript:");
    expect(words(bad)).toContain("Title 1");
  });

  it("shows a title and author as text", () => {
    const text = view({ news: [item("1", { title: '<"&', author: "<b>&" })] });
    expect(text).toContain("&#60;&#34;&#38;");
    expect(text).toContain("&#60;b&#62;&#38;");
  });

  it("names the repos that could not be polled", () => {
    const text = view({ failedRepos: ["o/p/a", "o/p/<b>"] });
    expect(words(text)).toContain(
      "Could not read pull requests from o/p/a, o/p/&#60;b&#62;.",
    );
  });

  it("shows the news error, never All quiet", () => {
    const quiet = view({ newsError: "boom" });
    expect(h1(quiet)).toBe("Could not load pull request news: boom");
    expect(words(quiet)).toBe("Could not load pull request news: boom");
    const busy = view({ newsError: "boom", sessions: [session("s")] });
    expect(h1(busy)).toBe("1 thing needs you");
    expect(words(busy)).toContain("Could not load pull request news: boom");
    expect(rows(busy)).toHaveLength(1);
    const both = view({ newsError: "boom", sessionsError: "bang" });
    expect(h1(both)).toBe("Could not load sessions: bang");
    expect(words(both)).toContain("Could not load pull request news: boom");
    expect(words(view({ newsError: "boom", sessions: null }))).toContain(
      "Could not load pull request news: boom",
    );
  });
});
