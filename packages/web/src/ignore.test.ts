import { afterEach, describe, expect, it, vi } from "vitest";
import { changeIgnore, focusAfter } from "./ignore.js";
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
