import { describe, expect, it } from "vitest";
import { parseLogLine } from "./parse-log-line.js";

const entry = (over: Record<string, unknown> = {}) => ({
  type: "assistant",
  timestamp: "2026-01-02T03:04:05.000Z",
  sessionId: "s1",
  cwd: "/work/app",
  gitBranch: "main",
  isSidechain: false,
  message: {
    id: "msg_1",
    model: "claude-x",
    usage: {
      input_tokens: 1,
      output_tokens: 2,
      cache_creation_input_tokens: 3,
      cache_read_input_tokens: 4,
    },
  },
  ...over,
});
const parse = (o: unknown) => parseLogLine(JSON.stringify(o));
const msg = (over: Record<string, unknown>) =>
  entry({ message: { ...entry().message, ...over } });

describe("parseLogLine", () => {
  it("maps an assistant entry to a session.message event", () => {
    expect(parse(entry())).toEqual({
      kind: "session.message",
      time: Date.UTC(2026, 0, 2, 3, 4, 5),
      itemId: "s1",
      path: "/work/app",
      repo: null,
      branch: "main",
      dedupKey: "msg_1",
      payload: {
        model: "claude-x",
        input: 1,
        output: 2,
        cacheWrite: 3,
        cacheRead: 4,
      },
    });
  });

  it("parses a subagent line like any other", () => {
    expect(parse(entry({ isSidechain: true }))?.kind).toBe("session.message");
  });

  it("returns null for bad JSON and empty lines", () => {
    expect(parseLogLine("{nope")).toBeNull();
    expect(parseLogLine("")).toBeNull();
  });

  it.each([
    ["non-assistant", entry({ type: "user" })],
    ["no message.id", msg({ id: undefined })],
    ["no usage", msg({ usage: undefined })],
    ["no model", msg({ model: undefined })],
    ["bad timestamp", entry({ timestamp: "nope" })],
    ["missing timestamp", entry({ timestamp: undefined })],
    ["missing sessionId", entry({ sessionId: undefined })],
    ["empty sessionId", entry({ sessionId: "" })],
  ])("returns null for %s", (_n, o) => {
    expect(parse(o)).toBeNull();
  });

  it("gives null for missing gitBranch and cwd", () => {
    const e = parse(entry({ gitBranch: undefined, cwd: undefined }));
    expect(e).toMatchObject({ branch: null, path: null });
  });

  it("counts a missing token as 0", () => {
    const e = parse(msg({ usage: { input_tokens: 5 } }));
    expect(e?.payload).toEqual({
      model: "claude-x",
      input: 5,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
    });
  });

  it.each([-1, 1.5, "3", null, [], {}])("returns null for token %j", (v) => {
    expect(parse(msg({ usage: { input_tokens: v } }))).toBeNull();
  });

  it("never throws on garbage", () => {
    const deep = JSON.parse(`${"[".repeat(500)}${"]".repeat(500)}`);
    for (const v of [
      null,
      [],
      1,
      "x",
      true,
      deep,
      { message: null },
      { message: [] },
    ]) {
      expect(() => parse(v)).not.toThrow();
      expect(() => parse(entry({ message: v }))).not.toThrow();
    }
    expect(() => parseLogLine(null as unknown as string)).not.toThrow();
  });
});
