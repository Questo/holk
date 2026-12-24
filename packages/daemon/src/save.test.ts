import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { DuplicateRuleError } from "./assign.js";
import { BadFieldError, saveConfig } from "./save.js";

const dir = mkdtempSync(join(tmpdir(), "holk-save-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const project = { id: "p1", clientId: "c1", name: "P1" };

function setup(paths: object[] = []) {
  const file = join(mkdtempSync(join(dir, "c-")), "config.json");
  writeFileSync(
    file,
    JSON.stringify({
      clients: [{ id: "c1", name: "C1" }],
      projects: [{ ...project, paths }],
    }),
  );
  const store = { getRoot: vi.fn(() => null), setRoot: () => {} };
  return { file, store };
}

describe("saveConfig", () => {
  it("writes in arrival order when an earlier save has a slow lookup", async () => {
    const { file, store } = setup();
    await Promise.all([
      saveConfig(file, store, {
        project: { ...project, name: "old", paths: [{ path: "/w/new" }] },
      }),
      saveConfig(file, store, { project: { ...project, name: "new" } }),
    ]);
    expect(JSON.parse(readFileSync(file, "utf8")).projects[0].name).toBe("new");
  });

  it("does not look up a saved path", async () => {
    const { file, store } = setup([{ path: "/w/a" }]);
    await saveConfig(file, store, {
      project: { ...project, paths: [{ path: "/w/a" }, { path: "/w/b" }] },
    });
    expect(store.getRoot.mock.calls).toEqual([["/w/b"]]);
  });

  it("saves no path root for a rejected save", async () => {
    const { file, store } = setup();
    const repo = mkdtempSync(join(dir, "r-"));
    execFileSync("git", ["-C", repo, "init", "-q"]);
    const setRoot = vi.spyOn(store, "setRoot");
    const paths = [{ path: repo }];
    await expect(
      saveConfig(file, store, { project: { ...project, name: 1, paths } }),
    ).rejects.toThrow();
    expect(setRoot).not.toHaveBeenCalled();
    await saveConfig(file, store, { project: { ...project, paths } });
    expect(setRoot).toHaveBeenCalledWith(repo, realpathSync(repo));
  });

  it.each([
    ["~ saved, absolute posted", true],
    ["absolute saved, ~ posted", false],
  ])("sees one path twice: %s", async (_name, tildeSaved) => {
    const forms = ["~/x", join(homedir(), "x")];
    const [first, second] = tildeSaved ? forms : forms.reverse();
    const { file, store } = setup([{ path: first }]);
    const other = { ...project, id: "p2", paths: [{ path: second }] };
    await expect(saveConfig(file, store, { project: other })).rejects.toThrow(
      DuplicateRuleError,
    );
  });

  it("words a rejected field as a problem with the posted entry", async () => {
    const { file, store } = setup();
    const save = saveConfig(file, store, { project: { ...project, name: 1 } });
    await expect(save).rejects.toThrow(BadFieldError);
    await expect(save).rejects.toThrow(
      /^Invalid entry: project\.name must be a string$/,
    );
  });
});
