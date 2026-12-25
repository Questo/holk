import { afterEach, describe, expect, it, vi } from "vitest";
import type { Dash } from "./dashboard-model.js";
import {
  changeIgnore,
  dropDirectory,
  focusAfter,
  focusTargets,
} from "./ignore.js";
import type { State } from "./screen.js";

const folder = (path: string) => ({ path, branch: null, lastTime: 0 });
const state = (ignoredPaths: string[] = [], ...paths: string[]): State => ({
  config: { mascot: true, clients: [], projects: [], ignoredPaths },
  sessions: [],
  folders: paths.map(folder),
  foldersError: "",
  online: true,
  picked: null,
  done: "",
});

function reply(body: string | null, status = 204) {
  const fetch = vi.fn(
    async (_url: string, _init?: RequestInit) => new Response(body, { status }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("changeIgnore", () => {
  it.each([true, false])(
    "posts the path as it is, ignored %s",
    async (ignored) => {
      const fetch = reply(null);
      await changeIgnore("/w/a b", ignored);
      expect(fetch).toHaveBeenCalledWith("/api/ignore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: `{"path":"/w/a b","ignored":${ignored}}`,
      });
    },
  );

  it("says the folder by name after Ignore, and picks nothing", async () => {
    reply(null);
    await expect(changeIgnore("/w/dot", true)).resolves.toEqual({
      done: "Done. I no longer show or count dot. You can undo this under Ignored folders.",
      doneKind: "ignored",
      picked: null,
      ignoreError: undefined,
    });
  });

  it("says the path after Stop ignoring", async () => {
    reply(null);
    await expect(changeIgnore("/w/dot", false)).resolves.toMatchObject({
      done: "Done. I count /w/dot again.",
      doneKind: "stopped",
    });
  });

  it.each([
    [true, "Could not ignore: path is a rule"],
    [false, "Could not stop ignoring: path is a rule"],
  ])("keeps the error for ignored %s", async (ignored, message) => {
    reply('{"error":"path is a rule"}', 409);
    await expect(changeIgnore("/w/a", ignored)).resolves.toEqual({
      done: "",
      ignoreError: { ignored, message },
    });
  });
});

describe("dropDirectory", () => {
  const dash = {
    sessions: [{ path: "/a" }, { path: "/b" }, { path: null }],
    usage: { clients: [], directories: [{ path: "/a" }, { path: "/b" }] },
  } as unknown as Dash;

  it("takes its sessions and usage off the page, and picks nothing", () => {
    expect(dropDirectory(dash, "/a")).toEqual({
      sessions: [{ path: "/b" }, { path: null }],
      usage: { clients: [], directories: [{ path: "/b" }] },
      picked: null,
      done: { directory: "/a", ignored: true },
    });
  });

  it("takes data that is not read yet", () => {
    const loading = { sessions: null, usage: null } as Dash;
    expect(dropDirectory(loading, "/a")).toMatchObject(loading);
  });
});

describe("focusTargets", () => {
  const dash = {
    days: 7,
    usage: { directories: [{ path: "/a" }, { path: "/b" }] },
  } as Dash;
  const quote = (attr: string, value: string) => `[${attr}=${value}]`;
  const rest = ['#usage [data-key=[""]] > summary', "#usage [data-act=days:7]"];

  it("goes from the bubble to Next, or to the headline", () => {
    expect(focusTargets(dash, "/a", true, quote)).toEqual([
      "#answers [data-pick]",
      "#needs h1",
    ]);
  });

  it("goes from a directory to the next one's Assign list", () => {
    expect(focusTargets(dash, "/a", false, quote)).toEqual([
      "#usage [name=assign:/b]",
      ...rest,
    ]);
  });

  it("goes from the last directory to Unassigned, then the range", () => {
    expect(focusTargets(dash, "/b", false, quote)).toEqual(rest);
  });
});

describe("focusAfter", () => {
  const folders = state([], "/a", "/b");
  const ignored = state(["/a", "/b"]);

  it("goes from a folder row to the next one, or to Add project", () => {
    expect(focusAfter(folders, "/a", true, false)).toEqual({
      row: "folder:/b",
    });
    expect(focusAfter(folders, "/b", true, false)).toEqual({});
  });

  it("goes from the bubble to Next", () => {
    expect(focusAfter(folders, "/a", true, true)).toEqual({ next: true });
  });

  it("goes to the next ignored row's button, or to Add project", () => {
    expect(focusAfter(ignored, "/a", false, false)).toEqual({
      act: "unignore:/b",
    });
    expect(focusAfter(ignored, "/b", false, false)).toEqual({});
  });
});
