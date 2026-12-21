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

  it("stops between files when shouldStop returns true", async () => {
    const { root, store, saved } = fresh();
    writeFileSync(join(root, "a.jsonl"), line("a"));
    writeFileSync(join(root, "b.jsonl"), line("b"));
    const log = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    };
    await scanLogs(
      root,
      store,
      log,
      async (p) => {
        saved.push(p);
        // If b is opened after the stop, the open fails and the log warns.
        rmSync(join(root, "b.jsonl"));
      },
      () => store.count() >= 1,
    );
    expect(store.count()).toBe(1);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("stops inside a file and resumes at the next line without loss or duplicates", async () => {
    const { root, store, scan } = fresh();
    const f = join(root, "a.jsonl");
    const first = line("é1", "/w/é"); // multi-byte
    writeFileSync(f, first + line("b") + line("c"));
    const log = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    };
    let stop = false;
    await scanLogs(
      root,
      store,
      log,
      async () => {
        stop = true;
      },
      () => stop,
    );
    expect(store.count()).toBe(1);
    expect(store.getOffset(f)).toBe(Buffer.byteLength(first));
    await scan();
    expect(store.count()).toBe(3);
  });

  it("saves offset 0 after a truncation even when the stop comes right after the read", async () => {
    const { root, store, scan } = fresh();
    const f = join(root, "a.jsonl");
    writeFileSync(f, line("a") + line("b") + line("c"));
    await scan();
    expect(store.count()).toBe(3);
    writeFileSync(f, line("n1"));
    const log = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    };
    let calls = 0;
    // Call 1 is the between-files check, call 2 is the check after the read.
    await scanLogs(
      root,
      store,
      log,
      async () => {},
      () => ++calls >= 2,
    );
    expect(store.getOffset(f)).toBe(0);
    appendFileSync(f, line("n2"));
    await scan();
    expect(store.count()).toBe(5);
  });

  it("lets a timer flip the stop flag while one large file is scanned", async () => {
    const { root, store, scan } = fresh();
    const f = join(root, "a.jsonl");
    const total = 5000;
    writeFileSync(
      f,
      Array.from({ length: total }, (_, i) => line(`m${i}`)).join(""),
    );
    const log = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    };
    let stop = false;
    let armed = false;
    await scanLogs(
      root,
      store,
      log,
      async () => {
        if (!armed) {
          armed = true;
          setImmediate(() => {
            stop = true;
          });
        }
      },
      () => stop,
    );
    expect(store.count()).toBeGreaterThan(0);
    expect(store.count()).toBeLessThan(total);
    await scan();
    expect(store.count()).toBe(total);
  });

  it("skips the parse loop when a stop arrives during the read", async () => {
    const { root, store, scan } = fresh();
    const f = join(root, "a.jsonl");
    writeFileSync(f, line("a") + line("b"));
    const log = {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    };
    let calls = 0;
    await scanLogs(
      root,
      store,
      log,
      async () => {},
      () => ++calls >= 2, // 1st: between files, 2nd: right after the read
    );
    expect(store.count()).toBe(0);
    expect(store.getOffset(f)).toBe(0);
    await scan();
    expect(store.count()).toBe(2);
  });

  describe("chunked read", () => {
    const quiet = { error() {}, warn() {}, info() {}, debug() {} };
    const ids = (store: ReturnType<typeof openStore>) =>
      store
        .messages(0, Number.MAX_SAFE_INTEGER)
        .map((e) => e.dedupKey as string)
        .sort();

    it("stops between chunks and saves the offset after the last whole line", async () => {
      const { root, store } = fresh();
      const f = join(root, "a.jsonl");
      const l = Buffer.byteLength(line("m0"));
      writeFileSync(f, line("m0") + line("m1") + line("m2") + line("m3"));
      let calls = 0;
      // Call 1: between files. Call 2: before chunk 1. Call 3: before chunk 2.
      await scanLogs(
        root,
        store,
        quiet,
        async () => {},
        () => ++calls >= 3,
        Math.floor(l * 1.5),
      );
      expect(calls).toBe(3);
      expect(ids(store)).toEqual(["m0"]);
      expect(store.getOffset(f)).toBe(l);
    });

    it("loses and repeats nothing when a stop hits each chunk boundary", async () => {
      const { root } = fresh();
      const f = join(root, "a.jsonl");
      const all = [
        line("é1", "/w/é✓"),
        line("b"),
        "{not json, spans a chunk\n",
        line("c", "/w/日本"),
        line("d"),
      ];
      writeFileSync(f, all.join("") + line("tail").trimEnd());
      for (let k = 2; k <= 40; k++) {
        const s = openStore(":memory:");
        let calls = 0;
        const stopAt = () => ++calls === k;
        await scanLogs(root, s, quiet, async () => {}, stopAt, 7);
        const off = s.getOffset(f);
        const ends = [0];
        for (const x of all)
          ends.push(ends[ends.length - 1] + Buffer.byteLength(x));
        expect(ends).toContain(off);
        await scanLogs(
          root,
          s,
          quiet,
          async () => {},
          () => false,
          7,
        );
        expect(ids(s)).toEqual(["b", "c", "d", "é1"]);
        expect(s.getOffset(f)).toBe(ends[ends.length - 1]);
        s.close();
      }
    });

    it("stores every event of a file much larger than the chunk size", async () => {
      const { root, store } = fresh();
      const total = 60;
      writeFileSync(
        join(root, "a.jsonl"),
        Array.from({ length: total }, (_, i) => line(`m${i}`)).join(""),
      );
      const alloc = vi.spyOn(Buffer, "alloc");
      try {
        await scanLogs(
          root,
          store,
          quiet,
          async () => {},
          () => false,
          50,
        );
        // Memory per read is bounded by the chunk size, not by the file size.
        expect(
          Math.max(...alloc.mock.calls.map(([n]) => n)),
        ).toBeLessThanOrEqual(50);
      } finally {
        alloc.mockRestore();
      }
      expect(store.count()).toBe(total);
    });

    it("saves the offset of processed lines when a later line fails", async () => {
      const { root, store, warn } = fresh();
      const f = join(root, "a.jsonl");
      const l = Buffer.byteLength(line("m0"));
      writeFileSync(f, line("m0") + line("m1") + line("m2") + line("m3"));
      let n = 0;
      const log = { error() {}, warn, info() {}, debug() {} };
      await scanLogs(
        root,
        store,
        log,
        async () => {
          if (++n === 3) throw new Error("boom");
        },
        () => false,
        l,
      );
      expect(warn).toHaveBeenCalled();
      expect(store.getOffset(f)).toBe(2 * l);
    });

    it("copies a line many chunks long only about once", async () => {
      const { root, store } = fresh();
      const long = `${"x".repeat(5000)}\n`;
      writeFileSync(join(root, "a.jsonl"), long + line("m0"));
      const concat = vi.spyOn(Buffer, "concat");
      try {
        await scanLogs(
          root,
          store,
          quiet,
          async () => {},
          () => false,
          10,
        );
        const copied = concat.mock.results.reduce(
          (n, r) => n + (r.value as Buffer).length,
          0,
        );
        expect(copied).toBeLessThanOrEqual(
          2 * (long.length + line("m0").length),
        );
      } finally {
        concat.mockRestore();
      }
      expect(store.count()).toBe(1);
    });

    it("saves the truncation reset when the stop comes before the first chunk", async () => {
      const { root, store, scan } = fresh();
      const f = join(root, "a.jsonl");
      writeFileSync(f, line("a") + line("b"));
      await scan();
      writeFileSync(f, line("n"));
      let calls = 0;
      await scanLogs(
        root,
        store,
        quiet,
        async () => {},
        () => ++calls >= 2,
        50,
      );
      expect(store.getOffset(f)).toBe(0);
    });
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

  it("keeps the offset before the failed line, so the next scan retries it", async () => {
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
    expect(store.getOffset(f)).toBe(Buffer.byteLength(line("a")));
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
