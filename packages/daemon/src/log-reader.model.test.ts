// Covers: packages/daemon/src/log-reader.ts (scanLogs), with parse-log-line.ts and store.ts.
// Synced to the working tree on branch issue-51-chunked-log-read, based on main 9e96f9d (issue #51: chunked read with a random chunk size per run, so lines and multi-byte characters span chunk boundaries; shouldStop is checked before each chunk and after each line).
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanLogs } from "./log-reader.js";
import { openStore } from "./store.js";

const SEEDS = 200;
const STEPS = 25;

// mulberry32: small seeded random generator.
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const line = (id: string) =>
  Buffer.from(
    `${JSON.stringify({
      type: "assistant",
      timestamp: "2026-01-02T03:04:05.000Z",
      sessionId: "s1",
      cwd: "/w/é✓",
      gitBranch: "main",
      message: { id, model: "m", usage: { input_tokens: 1 } },
    })}\n`,
  );

async function run(seed: number): Promise<string | null> {
  const next = rng(seed);
  const dir = mkdtempSync(join(tmpdir(), "holk-model-"));
  const file = join(dir, "a.jsonl");
  writeFileSync(file, "");
  const store = openStore(":memory:");
  const steps: string[] = [];
  const lines: Buffer[] = []; // complete lines, in file order
  let pending: Buffer | null = null; // rest of a half-written line
  let id = 0;
  // Throws at the k-th store write of the next scan.
  let crashAt = 0;
  let writes = 0;
  const guard = <T extends unknown[]>(fn: (...a: T) => void) => {
    return (...a: T) => {
      if (crashAt && ++writes === crashAt) throw new Error("crash");
      fn(...a);
    };
  };
  const crashing = {
    getOffset: (p: string) => store.getOffset(p),
    append: guard((e: Parameters<typeof store.append>[0]) => store.append(e)),
    setOffset: guard((p: string, o: number) => store.setOffset(p, o)),
  };
  const log = { error() {}, warn() {}, info() {}, debug() {} };
  let stopAfter = 0; // shouldStop turns true at its n-th call; 0 = never
  let polls = 0;
  const scan = () =>
    scanLogs(
      dir,
      crashing,
      log,
      async () => {},
      () => stopAfter > 0 && ++polls >= stopAfter,
      chunk,
    );
  const written = new Set<string>();
  const chunk = 1 + Math.floor(next() * 300); // small, so most lines span chunks
  try {
    for (let i = 0; i < STEPS; i++) {
      const r = next();
      if (r < 0.25 && !pending) {
        const l = line(`m${id++}`);
        appendFileSync(file, l);
        lines.push(l);
        steps.push("full");
      } else if (r < 0.45 && !pending) {
        const l = line(`m${id++}`);
        const cut = 1 + Math.floor(next() * (l.length - 2));
        appendFileSync(file, l.subarray(0, cut));
        pending = l.subarray(cut);
        lines.push(l);
        steps.push(`half(${cut})`);
      } else if (r < 0.6 && pending) {
        appendFileSync(file, pending);
        pending = null;
        steps.push("complete");
      } else if (r < 0.7) {
        // Scan first so every complete line is stored, then cut the file back.
        await scan();
        const keep = Math.floor(next() * (lines.length + 1));
        const done = pending ? lines.length - 1 : lines.length;
        const k = Math.min(keep, done);
        writeFileSync(file, Buffer.concat(lines.slice(0, k)));
        // A file that regrows past its offset before the next scan is not detected
        // (out of scope, SPEC 14), so scan right after the cut.
        await scan();
        // Lines after k are dropped: they are stored already, so they stay expected.
        for (const l of lines.slice(0, done)) written.add(l.toString());
        lines.length = k;
        pending = null;
        steps.push(`truncate(${k})`);
      } else if (r < 0.78) {
        stopAfter = 1 + Math.floor(next() * 12);
        polls = 0;
        steps.push(`stop@${stopAfter}`);
        await scan();
        stopAfter = 0;
      } else if (r < 0.88) {
        crashAt = 1 + Math.floor(next() * 3);
        writes = 0;
        steps.push(`crash@${crashAt}`);
        await scan();
        crashAt = 0;
      } else {
        await scan();
        steps.push("scan");
      }
    }
    await scan();
    const complete = lines.filter(
      (l) => !(pending && l === lines[lines.length - 1]),
    );
    for (const l of complete) written.add(l.toString());
    const expected = [...written]
      .map((s) => JSON.parse(s).message.id as string)
      .sort();
    const got = store
      .messages(0, Number.MAX_SAFE_INTEGER)
      .map((e) => e.dedupKey as string)
      .sort();
    const rows = store.count();
    if (
      JSON.stringify(got) !== JSON.stringify(expected) ||
      rows !== expected.length
    ) {
      const miss = expected.filter((x) => !got.includes(x));
      return `miss=${miss} seed=${seed} steps=[${steps.join(", ")}] expected=${expected.length} got=${got.length} rows=${rows}`;
    }
    return null;
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("log reader model", () => {
  it("stores every complete line exactly once over random step sequences", async () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const failure = await run(seed);
      if (failure) expect.fail(failure);
    }
  });
});
