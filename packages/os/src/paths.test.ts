import { describe, expect, it } from "vitest";
import { configDir, dataDir } from "./paths.js";

const linux = (env: Record<string, string | undefined>) => ({
  platform: "linux" as const,
  home: "/home/u",
  env,
});

describe("dataDir", () => {
  it("uses XDG_DATA_HOME on Linux", () => {
    expect(dataDir(linux({ XDG_DATA_HOME: "/x/data" }))).toBe("/x/data/holk");
  });
  it.each([undefined, "", "relative/dir"])(
    "falls back when XDG_DATA_HOME is %j",
    (v) => {
      expect(dataDir(linux({ XDG_DATA_HOME: v }))).toBe(
        "/home/u/.local/share/holk",
      );
    },
  );
  it("uses Application Support on macOS", () => {
    expect(dataDir({ platform: "darwin", home: "/Users/u", env: {} })).toBe(
      "/Users/u/Library/Application Support/holk",
    );
  });
  it("uses LOCALAPPDATA on Windows", () => {
    expect(
      dataDir({
        platform: "win32",
        home: "C:\\Users\\u",
        env: { LOCALAPPDATA: "C:\\L" },
      }),
    ).toBe("C:\\L\\holk");
  });
});

const win = (env: Record<string, string | undefined>) => ({
  platform: "win32" as const,
  home: "C:\\Users\\u",
  env,
});

describe("win32 fallbacks", () => {
  it.each([undefined, "", "relative\\dir"])(
    "dataDir falls back when LOCALAPPDATA is %j",
    (v) => {
      expect(dataDir(win({ LOCALAPPDATA: v }))).toBe(
        "C:\\Users\\u\\AppData\\Local\\holk",
      );
    },
  );
  it.each([undefined, "", "relative\\dir"])(
    "configDir falls back when APPDATA is %j",
    (v) => {
      expect(configDir(win({ APPDATA: v }))).toBe(
        "C:\\Users\\u\\AppData\\Roaming\\holk",
      );
    },
  );
});

describe("configDir", () => {
  it("uses XDG_CONFIG_HOME on Linux", () => {
    expect(configDir(linux({ XDG_CONFIG_HOME: "/x/cfg" }))).toBe("/x/cfg/holk");
  });
  it.each([undefined, "", "relative/dir"])(
    "falls back when XDG_CONFIG_HOME is %j",
    (v) => {
      expect(configDir(linux({ XDG_CONFIG_HOME: v }))).toBe(
        "/home/u/.config/holk",
      );
    },
  );
  it("uses Application Support on macOS", () => {
    expect(configDir({ platform: "darwin", home: "/Users/u", env: {} })).toBe(
      "/Users/u/Library/Application Support/holk",
    );
  });
  it("uses APPDATA on Windows", () => {
    expect(
      configDir({
        platform: "win32",
        home: "C:\\Users\\u",
        env: { APPDATA: "C:\\A" },
      }),
    ).toBe("C:\\A\\holk");
  });
});
