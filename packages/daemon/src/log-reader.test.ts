import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { scanLogs } from "./log-reader.js";
import { openStore } from "./store.js";

const dir = mkdtempSync(join(tmpdir(), "holk-logreader-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
const fresh = () => {
  const root = join(dir, `r${n++}`);
  mkdirSync(root, { recursive: true });
  const store = openStore(":memory:");
  const warn = vi.fn();
  const log = { error: vi.fn(), warn, info: vi.fn(), debug: vi.fn() };
  const saved: string[] = [];
  const saveRoot = async (p: string) => {
    saved.push(p);
  };
  const scan = () => scanLogs(root, store, log, saveRoot);
  return { root, store, warn, saved, scan };
};
const line = (id: string, cwd: string | null = "/w/app") =>
  `${JSON.stringify({
    type: "assistant",
    timestamp: "2026-01-02T03:04:05.000Z",
    sessionId: "s1",
    cwd,
    gitBranch: "main",
    message: { id, model: "m", usage: { input_tokens: 1 } },
  })}\n`;

describe("scanLogs", () => {
  it("finds files in subfolders and stores events and roots", async () => {
    const { root, store, saved, scan } = fresh();
    const sub = join(root, "p", "s1", "subagents");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(root, "p", "a.jsonl"), line("a"));
    writeFileSync(join(sub, "agent-1.jsonl"), line("b") + line("c", null));
    writeFileSync(join(root, "p", "x.txt"), line("d"));
    await scan();
    expect(store.count()).toBe(3);
    expect(saved).toEqual(["/w/app", "/w/app"]);
  });

  it("scans nothing for a missing root", async () => {
    const { root, store, scan } = fresh();
    rmSync(root, { recursive: true });
    await expect(scan()).resolves.toBeUndefined();
    expect(store.count()).toBe(0);
  });

  it("leaves a partial line and saves a byte offset", async () => {
    const { root, store, scan } = fresh();
    const f = join(root, "a.jsonl");
    const first = line("é1", "/w/é"); // multi-byte
    writeFileSync(f, first + line("p").slice(0, 20));
    await scan();
    expect(store.count()).toBe(1);
    expect(store.getOffset(f)).toBe(Buffer.byteLength(first));
  });

  it("stores nothing on an unchanged file, only new lines on growth, and a completed line once", async () => {
    const { root, store, scan } = fresh();
    const f = join(root, "a.jsonl");
    const second = line("b");
    writeFileSync(f, line("a") + second.slice(0, 15));
    await scan();
    await scan();
    expect(store.count()).toBe(1);
    appendFileSync(f, second.slice(15) + line("c"));
    await scan();
    await scan();
    expect(store.count()).toBe(3);
  });

  it("skips unparsable lines and still advances the offset", async () => {
    const { root, store, scan } = fresh();
    const f = join(root, "a.jsonl");
    writeFileSync(f, `{nope\n${line("a")}`);
    await scan();
    expect(store.count()).toBe(1);
    expect(store.getOffset(f)).toBe(Buffer.byteLength(`{nope\n${line("a")}`));
  });

  it("starts again at 0 for a shorter file, without duplicates", async () => {
    const { root, store, scan } = fresh();
    const f = join(root, "a.jsonl");
    writeFileSync(f, line("a") + line("b"));
    await scan();
    writeFileSync(f, line("a"));
    await scan();
    expect(store.count()).toBe(2);
    expect(store.getOffset(f)).toBe(Buffer.byteLength(line("a")));
  });

  it("keeps the offset when storing fails, so the next scan retries", async () => {
    const { root, store, warn, scan } = fresh();
    const f = join(root, "a.jsonl");
    writeFileSync(f, line("a") + line("b"));
    const real = store.append.bind(store);
    let calls = 0;
    store.append = (e) => {
      if (++calls === 2) throw new Error("boom");
      real(e);
    };
    await scan();
    expect(store.getOffset(f)).toBe(0);
    expect(warn).toHaveBeenCalled();
    await scan();
    expect(store.count()).toBe(2);
  });

  it("warns on an unreadable file and scans the others", async () => {
    const { root, store, warn, scan } = fresh();
    const bad = join(root, "a.jsonl");
    writeFileSync(bad, line("a"));
    writeFileSync(join(root, "b.jsonl"), line("b"));
    chmodSync(bad, 0o000);
    await scan();
    chmodSync(bad, 0o644);
    // root user can read a mode 000 file; then both files are stored and no warn is logged.
    if (process.getuid?.() !== 0) {
      expect(warn).toHaveBeenCalledOnce();
      expect(store.count()).toBe(1);
    }
  });

  it("does not start a second scan while one runs", async () => {
    const { root, store, scan } = fresh();
    writeFileSync(join(root, "a.jsonl"), line("a"));
    const appends = vi.spyOn(store, "append");
    await Promise.all([scan(), scan()]);
    expect(appends).toHaveBeenCalledOnce();
    await scan();
    expect(store.count()).toBe(1);
  });

  it("warns on an unreadable folder and scans the other folders", async () => {
    const { root, store, warn, scan } = fresh();
    mkdirSync(join(root, "bad"));
    mkdirSync(join(root, "good"));
    writeFileSync(join(root, "bad", "a.jsonl"), line("a"));
    writeFileSync(join(root, "good", "b.jsonl"), line("b"));
    chmodSync(join(root, "bad"), 0o000);
    await scan();
    chmodSync(join(root, "bad"), 0o755);
    if (process.getuid?.() !== 0) {
      expect(warn).toHaveBeenCalledOnce();
      expect(store.count()).toBe(1);
    }
  });

  it("ignores folders and FIFOs named *.jsonl", { timeout: 3000 }, async () => {
    const { root, store, warn, scan } = fresh();
    mkdirSync(join(root, "foo.jsonl"));
    execFileSync("mkfifo", [join(root, "x.jsonl")]);
    writeFileSync(join(root, "foo.jsonl", "in.jsonl"), line("a"));
    await scan();
    expect(warn).not.toHaveBeenCalled();
    expect(store.count()).toBe(1);
    await scan(); // the guard is released
  });
});
