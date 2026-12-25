import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client, Project } from "./api.js";
import { listView, staleFolders } from "./list.js";
import type { State } from "./screen.js";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

const acme: Client = {
  id: "acme",
  name: "Acme <AS>",
  color: "#2A6DA6",
  ticketRegex: "ACM-\\d+",
  connections: [
    { id: "c1", provider: "azure-devops", organization: "acme-org" },
    { id: "c2", provider: "azure-devops", organization: "acme-two" },
  ],
};
const shop: Project = {
  id: "shop",
  clientId: "acme",
  name: "Web <shop>",
  paths: [
    { path: "/w/shop", connectionId: "c1", repo: "Web/shop" },
    { path: "/w/shop-docs" },
  ],
};

const view = ({
  clients = [] as Client[],
  projects = [] as Project[],
  ignoredPaths = undefined as string[] | undefined,
  ...rest
}: Partial<State> & {
  clients?: Client[];
  projects?: Project[];
  ignoredPaths?: string[];
} = {}) =>
  listView({
    config: { mascot: true, clients, projects, ignoredPaths },
    sessions: [],
    folders: [],
    foldersError: "",
    online: true,
    picked: null,
    done: "",
    ...rest,
  }).text;

const row = (text: string, key: string) =>
  text.match(new RegExp(`<li[^>]*data-row="${key}".*?</li>`, "s"))?.[0] ?? "";
const words = (markup: string) =>
  markup
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const folder = (path: string, lastTime = NOW - 19 * MIN) => ({
  path,
  branch: null,
  lastTime,
});
const withToken = (
  tokenState: "refused" | "missing" | "unchecked",
): Client => ({
  ...acme,
  connections: [
    {
      id: "c 1",
      provider: "azure-devops",
      organization: "acme-org",
      tokenState,
    },
  ],
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("listView", () => {
  it("shows only the title and Add project when there is nothing", () => {
    const text = view();
    expect(words(text)).toBe("Clients &amp; projects Add project");
    expect(text).toMatch(/<a[^>]*id="add"[^>]*href="#add"/);
  });

  it("shows each loose folder with name, path, last time and setup link", () => {
    const text = view({ folders: [folder("/s/<csv> tools")] });
    const li = row(text, "folder:/s/&#60;csv&#62; tools");
    expect(words(text)).toContain("Folders without a project 1");
    expect(words(li)).toContain("&#60;csv&#62; tools");
    expect(words(li)).toContain("/s/&#60;csv&#62; tools");
    expect(words(li)).toContain("Last session 19 min ago");
    expect(li).toContain('href="#project=%2Fs%2F%3Ccsv%3E%20tools"');
    expect(words(li)).toContain("Set up project for &#60;csv&#62; tools");
    expect(text).not.toContain("<csv>");
  });

  it("gives each loose folder an Ignore button that names its path", () => {
    const li = row(
      view({ folders: [folder("/s/<a>")] }),
      "folder:/s/&#60;a&#62;",
    );
    expect(li).toContain(
      '<button type="button" class="button plain" data-act="ignore:/s/&#60;a&#62;">Ignore<span class="sr"> /s/&#60;a&#62;</span></button>',
    );
  });

  it("lists ignored folders last, with a count, plain paths and Stop ignoring", () => {
    const text = view({ clients: [acme], ignoredPaths: ["/o/<dot>", "/o/b"] });
    expect(words(text)).toContain("Ignored folders 2 /o/&#60;dot&#62;");
    expect(text).toContain(
      '<button type="button" class="button plain" data-act="unignore:/o/&#60;dot&#62;">Stop ignoring<span class="sr"> /o/&#60;dot&#62;</span></button>',
    );
    const section = text.slice(text.indexOf("Ignored folders"));
    expect(section).not.toMatch(/data-row|data-pick|<svg/);
    expect(text.indexOf('data-row="client:acme"')).toBeLessThan(
      text.indexOf("Ignored folders"),
    );
  });

  it("shows ignored folders on a new install without sessions", () => {
    expect(words(view({ ignoredPaths: ["/o/a"] }))).toContain(
      "Ignored folders 1 /o/a",
    );
  });

  it.each([[undefined], [[]]])("hides the ignored section for %j", (paths) => {
    expect(view({ ignoredPaths: paths })).not.toContain("Ignored folders");
  });

  it.each([
    [true, "Folders without a project 1", "Ignored folders"],
    [false, "Ignored folders 1", undefined],
  ])(
    "shows a failure, ignored %s, in its section and keeps the row",
    (ignored, heading, after) => {
      const text = words(
        view({
          folders: [folder("/a")],
          ignoredPaths: ["/o"],
          ignoreError: { ignored, message: "Could not <x>" },
        }),
      );
      const section = text.slice(
        text.indexOf(heading),
        after ? text.indexOf(after) : undefined,
      );
      expect(section).toContain("Could not &#60;x&#62;");
      expect(text.match(/Could not/g)).toHaveLength(1);
      expect(section).toContain(ignored ? "/a" : "/o");
    },
  );

  it("does not list a folder that is ignored, or inside an ignored one", () => {
    const text = view({
      folders: ["/o", "/o/sub", "C:\\o\\sub", "/other"].map((p) => folder(p)),
      ignoredPaths: ["/o", "C:\\o"],
    });
    expect([...text.matchAll(/data-row="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "folder:/other",
    ]);
    expect(words(text)).toContain("Folders without a project 1");
  });

  it("knows when the folders were read for another ignored list", () => {
    const config = { mascot: true, clients: [], projects: [] };
    const now = { ...config, ignoredPaths: ["/a"] };
    expect(staleFolders("[]", now)).toBe(true);
    expect(staleFolders(undefined, config)).toBe(true);
    expect(staleFolders('["/a"]', now)).toBe(false);
    expect(staleFolders("[]", config)).toBe(false);
  });

  it.each([
    [0, "just now"],
    [59, "59 min ago"],
    [60, "1 hour ago"],
    [23 * 60, "23 hours ago"],
    [24 * 60, "1 day ago"],
    [14 * 24 * 60, "2 weeks ago"],
  ])("says when the last session was, %i minutes back", (minutes, said) => {
    const text = view({ folders: [folder("/a", NOW - minutes * MIN)] });
    expect(words(text)).toContain(`Last session ${said}`);
  });

  it("shows each client with box, organizations, pattern and Edit", () => {
    const text = view({ clients: [acme] });
    const li = row(text, "client:acme");
    expect(li).toContain('data-paint="#2A6DA6"');
    expect(words(li)).toContain("Acme &#60;AS&#62;");
    expect(words(li)).toContain("acme-org, acme-two");
    expect(words(li)).toContain("Tickets ACM-\\d+");
    expect(li).toContain('href="#client=acme"');
    expect(words(li)).toContain("Edit Acme &#60;AS&#62;");
    expect(text).not.toContain("<AS>");
  });

  it("shows the projects after their client, with every path", () => {
    const other: Client = { id: "b", name: "Beta" };
    const text = view({
      clients: [acme, other],
      projects: [{ ...shop, id: "p2", clientId: "b", paths: [] }, shop],
    });
    const li = row(text, "project:shop");
    expect(li).toContain('data-paint="#2A6DA6"');
    expect(words(li)).toContain("Web &#60;shop&#62;");
    expect(words(li)).toContain("/w/shop acme-org / Web/shop");
    expect(words(li)).toContain("/w/shop-docs AI use only");
    expect([...text.matchAll(/data-row="([^"]*)"/g)].map((m) => m[1])).toEqual([
      "client:acme",
      "project:shop",
      "client:b",
      "project:p2",
    ]);
  });

  it("gives each project an Edit link that names it", () => {
    const li = row(
      view({ clients: [acme], projects: [{ ...shop, id: "p 1" }] }),
      "project:p 1",
    );
    expect(li).toContain('href="#edit=p%201"');
    expect(words(li)).toContain("Edit Web &#60;shop&#62;");
  });

  it.each([
    ["refused", "Token refused"],
    ["missing", "Token missing"],
  ] as const)("marks a %s token on the client", (state, said) => {
    const li = row(view({ clients: [withToken(state)] }), "client:acme");
    expect(li).toContain("box lit");
    expect(words(li)).toContain(`${said}. No pull request news from acme-org.`);
    expect(li).toContain('href="#client=acme:c%201"');
    expect(words(li)).toContain("Paste a new token for Acme &#60;AS&#62;");
  });

  it("shows no mark for an unchecked token", () => {
    const li = row(view({ clients: [withToken("unchecked")] }), "client:acme");
    expect(li).toContain("<svg");
    expect(li).not.toContain("lit");
    expect(li).not.toContain("Token");
  });

  it("never lights a folder or project box", () => {
    const text = view({
      clients: [withToken("refused")],
      projects: [shop],
      folders: [folder("/a")],
    });
    for (const key of ["folder:/a", "project:shop"]) {
      expect(row(text, key)).toContain("<svg");
      expect(row(text, key)).not.toContain("lit");
    }
  });

  it("marks the picked row and lets each row be picked", () => {
    const text = view({
      clients: [acme],
      projects: [shop],
      folders: [folder("/a")],
      picked: "project:shop",
    });
    for (const key of ["client:acme", "project:shop", "folder:/a"])
      expect(row(text, key)).toContain(`data-pick="${key}"`);
    expect(row(text, "project:shop")).toContain('aria-current="true"');
    expect(text.match(/aria-current/g)).toHaveLength(1);
  });

  it("says what a client or project lacks", () => {
    const text = view({
      clients: [{ id: "b", name: "Beta" }],
      projects: [],
    });
    expect(words(row(text, "client:b"))).toContain("No projects yet");
    expect(words(row(text, "client:b"))).toContain(
      "No Azure DevOps organization",
    );
    const empty = view({
      clients: [acme],
      projects: [{ ...shop, paths: undefined }],
    });
    expect(words(row(empty, "project:shop"))).toContain(
      "No folders. Nothing is counted here.",
    );
    expect(words(empty)).not.toContain("No projects yet");
  });

  it("shows the folders error in the folders section", () => {
    const text = view({ foldersError: "Cannot read <sessions>" });
    expect(words(text)).toContain(
      "Folders without a project Cannot read &#60;sessions&#62;",
    );
  });
});
