import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { configDir, dataDir } from "../packages/os/src/index.js";

const atLoad = homedir();
let inBeforeAll = "";
beforeAll(() => {
  inBeforeAll = homedir();
});

const tempHome = join(tmpdir(), "holk-test-home-");

function expectIsolated() {
  const home = homedir();
  expect(home.startsWith(tempHome)).toBe(true);
  expect(process.env.HOME).toBe(home);
  expect(process.env.USERPROFILE).toBe(home);
  for (const key of [
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_STATE_HOME",
    "APPDATA",
    "LOCALAPPDATA",
  ]) {
    expect(process.env[key]).toBeUndefined();
  }
  expect(Object.keys(process.env).filter((k) => k.startsWith("GIT_"))).toEqual(
    [],
  );
  expect(configDir().startsWith(home)).toBe(true);
  expect(dataDir().startsWith(home)).toBe(true);
}

describe("test environment", () => {
  let previous = "";

  it("isolates module code, beforeAll and the test body", () => {
    expect(atLoad.startsWith(tempHome)).toBe(true);
    expect(inBeforeAll).toBe(atLoad);
    expectIsolated();
    previous = homedir();
    process.env.HOME = "/changed";
    process.env.GIT_DIR = "/changed";
    vi.stubEnv("XDG_CONFIG_HOME", "/changed");
  });

  it("gives the next test a new, isolated home", () => {
    expectIsolated();
    expect(homedir()).not.toBe(previous);
  });

  it("stays isolated after vi.unstubAllEnvs()", () => {
    vi.stubEnv("HOME", "/stubbed");
    vi.stubEnv("GIT_DIR", "/stubbed");
    vi.unstubAllEnvs();
    expectIsolated();
  });
});
