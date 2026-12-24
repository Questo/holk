import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planHooks, readSettings, writeSettings } from "./settings.js";

const EVENTS = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "Stop",
  "Notification",
];
const HOOK = {
  command: "/usr/bin/node",
  args: ["/opt/holk/dist/hook.js", "24655"],
};
const ENTRY = { type: "command", ...HOOK, timeout: 2 };
const OTHER = { type: "command", command: "notify-send done" };
const OLD = { type: "command", command: "node /x/holk/dist/hook.js 1" };

const parse = (text: string | undefined) => JSON.parse(text ?? "null");
const json = (value: unknown) => JSON.stringify(value);
const installed = () =>
  Object.fromEntries(EVENTS.map((e) => [e, [{ hooks: [ENTRY] }]]));

describe("planHooks", () => {
  it("adds one group without matcher to each of the five events", () => {
    const plan = planHooks(undefined, HOOK);
    expect(parse(plan.text)).toEqual({ hooks: installed() });
    expect(plan.removed).toEqual([]);
    expect(plan.added).toEqual(EVENTS.map((event) => ({ event, hook: ENTRY })));
  });

  it.each([
    ["exec form", ENTRY],
    ["shell string", OLD],
    [
      "backslashes",
      { type: "command", command: 'node "C:\\a\\holk\\dist\\hook.js" 1' },
    ],
    [
      "args only",
      { type: "command", command: "node", args: ["holk/dist/hook.js"] },
    ],
  ])("removes a Holk hook in any event: %s", (_name, hook) => {
    const plan = planHooks(
      json({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [hook] }] } }),
      undefined,
    );
    expect(parse(plan.text)).toEqual({});
    expect(plan.removed).toEqual([{ event: "PreToolUse", hook }]);
    expect(plan.added).toEqual([]);
  });

  it("replaces old entries", () => {
    const plan = planHooks(json({ hooks: { Stop: [{ hooks: [OLD] }] } }), HOOK);
    expect(parse(plan.text).hooks.Stop).toEqual([{ hooks: [ENTRY] }]);
    expect(plan.removed).toEqual([{ event: "Stop", hook: OLD }]);
    expect(plan.added).toHaveLength(5);
  });

  it("keeps all other settings and hooks", () => {
    const near = [
      { type: "command", command: "node /x/notholk/dist/hook.js" },
      { type: "command", command: "node /x/holk/dist/hook.json" },
      { type: "prompt", prompt: "holk/dist/hook.js" },
    ];
    const current = {
      model: "x",
      hooks: {
        Stop: [{ matcher: "m", hooks: [OLD, OTHER, ...near] }],
        PreToolUse: [{ hooks: [] }],
        PostToolUse: [],
      },
    };
    expect(parse(planHooks(json(current), undefined).text)).toEqual({
      model: "x",
      hooks: {
        Stop: [{ matcher: "m", hooks: [OTHER, ...near] }],
        PreToolUse: [{ hooks: [] }],
        PostToolUse: [],
      },
    });
  });

  it("drops only the group and event that the removal emptied", () => {
    const current = {
      hooks: {
        Stop: [{ hooks: [OLD] }, { hooks: [OTHER] }],
        SessionEnd: [{ hooks: [OLD] }],
      },
    };
    expect(parse(planHooks(json(current), undefined).text)).toEqual({
      hooks: { Stop: [{ hooks: [OTHER] }] },
    });
  });

  it.each([
    ["in a later group", [{ hooks: [ENTRY] }, { hooks: [OTHER] }]],
    ["in the same group", [{ hooks: [ENTRY, OTHER] }]],
  ])("changes nothing when another hook follows %s", (_name, stop) => {
    const current = json({ hooks: { ...installed(), Stop: stop } });
    expect(planHooks(current, HOOK)).toEqual({
      text: undefined,
      removed: [],
      added: [],
    });
  });

  it.each([
    ["a matcher", [{ matcher: "m", hooks: [ENTRY] }]],
    ["a duplicate", [{ hooks: [ENTRY] }, { hooks: [ENTRY] }]],
  ])("rewrites an event with %s", (_name, stop) => {
    const current = json({ hooks: { ...installed(), Stop: stop } });
    const plan = planHooks(current, HOOK);
    expect(parse(plan.text).hooks.Stop).toEqual([{ hooks: [ENTRY] }]);
    expect(plan.added).toEqual([{ event: "Stop", hook: ENTRY }]);
  });

  it.each([undefined, "{}", json({ hooks: { Stop: [{ hooks: [OTHER] }] } })])(
    "removes nothing from %s",
    (current) => {
      expect(planHooks(current, undefined)).toEqual({
        text: undefined,
        removed: [],
        added: [],
      });
    },
  );

  it.each([
    "",
    "{",
    "null",
    "[]",
    "1",
    '{"hooks":[]}',
    '{"hooks":null}',
    '{"hooks":{"Stop":{}}}',
    '{"hooks":{"Stop":[1]}}',
    '{"hooks":{"Stop":[{}]}}',
    '{"hooks":{"Stop":[{"hooks":{}}]}}',
  ])("throws on %j", (current) => {
    expect(() => planHooks(current, HOOK)).toThrow();
  });
});

describe("files", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "holk-settings-"));
    file = join(dir, "settings.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const mode = (path: string) => statSync(path).mode & 0o777;

  it("reads a file, and undefined for a missing one", () => {
    expect(readSettings(file)).toBeUndefined();
    writeFileSync(file, "a");
    expect(readSettings(file)).toBe("a");
  });

  it("throws on a FIFO instead of blocking", () => {
    execFileSync("mkfifo", [file]);
    expect(() => readSettings(file)).toThrow("not a file");
  });

  it("creates the folder and a 0600 file", () => {
    const nested = join(dir, "a", "settings.json");
    writeSettings(nested, undefined, "new");
    expect(readFileSync(nested, "utf8")).toBe("new");
    expect(mode(nested)).toBe(0o600);
    expect(readdirSync(join(dir, "a"))).toEqual(["settings.json"]);
  });

  it("keeps the file mode", () => {
    writeFileSync(file, "old");
    chmodSync(file, 0o664);
    writeSettings(file, "old", "new");
    expect(readFileSync(file, "utf8")).toBe("new");
    expect(mode(file)).toBe(0o664);
  });

  it("follows a relative symlink through a linked folder", () => {
    mkdirSync(join(dir, "real", "claude"), { recursive: true });
    symlinkSync(join(dir, "real", "claude"), join(dir, "link"));
    writeFileSync(join(dir, "real", "target.json"), "old");
    const path = join(dir, "link", "settings.json");
    symlinkSync("../target.json", path);
    writeSettings(path, "old", "new");
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(dir, "real", "target.json"), "utf8")).toBe("new");
  });

  it("creates the target of a dangling symlink", () => {
    symlinkSync("dotfiles/settings.json", file);
    writeSettings(file, undefined, "new");
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(dir, "dotfiles", "settings.json"), "utf8")).toBe(
      "new",
    );
  });

  it.each([
    ["changed", "other", "old"],
    ["created", "other", undefined],
    ["removed", undefined, "old"],
  ])("throws if the file was %s", (_name, actual, expected) => {
    if (actual !== undefined) writeFileSync(file, actual);
    expect(() => writeSettings(file, expected, "new")).toThrow("changed");
    expect(existsSync(file) ? readFileSync(file, "utf8") : undefined).toBe(
      actual,
    );
    expect(readdirSync(dir)).toEqual(
      actual === undefined ? [] : ["settings.json"],
    );
  });
});
