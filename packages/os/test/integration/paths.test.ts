import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { configDir, dataDir } from "../../src/index.js";

describe("paths integration", () => {
  it("uses real defaults and does not create directories", () => {
    const d = dataDir();
    const c = configDir();
    expect(d.endsWith("holk")).toBe(true);
    expect(c.endsWith("holk")).toBe(true);
    if (process.platform === "linux" && !process.env.XDG_DATA_HOME) {
      expect(d).toBe(`${homedir()}/.local/share/holk`);
    }
    const home = "/nonexistent-holk-test-home";
    dataDir({ platform: "linux", home, env: {} });
    configDir({ platform: "darwin", home, env: {} });
    expect(existsSync(home)).toBe(false);
  });
  it("exports from the package index", () => {
    expect(typeof dataDir).toBe("function");
  });
});
