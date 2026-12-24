import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, vi } from "vitest";

const homes: string[] = [];
const newHome = () => {
  const home = mkdtempSync(join(tmpdir(), "holk-test-home-"));
  homes.push(home);
  return home;
};

// Assigns process.env directly, so vi.unstubAllEnvs() cannot bring real values back.
function isolate(home: string) {
  const drop = [
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "XDG_STATE_HOME",
    "APPDATA",
    "LOCALAPPDATA",
  ];
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("GIT_") || drop.includes(key)) delete process.env[key];
  }
  process.env.HOME = home;
  process.env.USERPROFILE = home;
}

// At load time, so module-level code and beforeAll hooks are isolated too.
const fileHome = newHome();
isolate(fileHome);
beforeEach(() => isolate(newHome()));
afterEach(() => {
  // Drops stubs first, so a later unstub cannot restore this test's values.
  vi.unstubAllEnvs();
  isolate(fileHome);
});
afterAll(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});
