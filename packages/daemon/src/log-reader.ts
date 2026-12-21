import type { Dirent } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "./log.js";
import { parseLogLine } from "./parse-log-line.js";
import type { Store } from "./store.js";

type ScanStore = Pick<Store, "append" | "getOffset" | "setOffset">;

// Bytes read per chunk; tests pass a smaller size.
const CHUNK_SIZE = 1024 * 1024;

// A scan that is still running makes a second call return at once.
const running = new WeakSet<object>();

export async function scanLogs(
  root: string,
  store: ScanStore,
  log: Logger,
  saveRoot: (path: string) => Promise<void>,
  shouldStop: () => boolean = () => false,
  chunkSize = CHUNK_SIZE,
): Promise<void> {
  if (running.has(store)) return;
  running.add(store);
  try {
    for (const path of await findLogs(root, log, true)) {
      if (shouldStop()) return;
      try {
        await scanFile(path, store, saveRoot, shouldStop, chunkSize);
      } catch (e) {
        log.warn(`log reader: cannot read ${path}: ${(e as Error).message}`);
      }
    }
  } finally {
    running.delete(store);
  }
}

// Regular files only: opening a FIFO would block the reader for good.
async function findLogs(
  dir: string,
  log: Logger,
  isRoot = false,
): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    // A missing root is not an error; any other failing folder is logged.
    if (!(isRoot && (e as { code?: string }).code === "ENOENT")) {
      log.warn(`log reader: cannot read ${dir}: ${(e as Error).message}`);
    }
    return [];
  }
  const found: string[] = [];
  for (const d of entries) {
    const path = join(dir, d.name);
    if (d.isDirectory()) found.push(...(await findLogs(path, log)));
    else if (d.isFile() && d.name.endsWith(".jsonl")) found.push(path);
  }
  return found;
}

async function scanFile(
  path: string,
  store: ScanStore,
  saveRoot: (path: string) => Promise<void>,
  shouldStop: () => boolean,
  chunkSize: number,
) {
  const f = await open(path, "r");
  const saved = store.getOffset(path);
  let start = saved;
  let lines = 0;
  let done = start; // byte after the last processed complete line
  try {
    const { size } = await f.stat();
    if (size < start) start = 0;
    done = start;
    let readPos = start; // next byte to read
    // Pieces of a partial line. Only new bytes are searched for \n and a line is
    // joined once, when it ends, so a very long line costs linear time.
    let parts: Buffer[] = [];
    // Checked before each chunk, so a truncation reset is saved even on an early stop.
    while (readPos < size && !shouldStop()) {
      const chunk = Buffer.alloc(Math.min(chunkSize, size - readPos));
      const { bytesRead } = await f.read(chunk, 0, chunk.length, readPos);
      if (bytesRead === 0) break;
      readPos += bytesRead;
      const data = chunk.subarray(0, bytesRead);
      let pos = 0; // start of the unprocessed part of data
      let stopped = false;
      for (
        let nl = data.indexOf(0x0a);
        nl !== -1;
        nl = data.indexOf(0x0a, pos)
      ) {
        parts.push(data.subarray(pos, nl));
        const text = (
          parts.length === 1 ? parts[0] : Buffer.concat(parts)
        ).toString("utf8");
        const length = parts.reduce((n, x) => n + x.length, 0);
        parts = [];
        const event = parseLogLine(text);
        if (event) {
          store.append(event);
          if (event.path !== null) await saveRoot(event.path);
        }
        pos = nl + 1;
        done += length + 1;
        // Yield so signal and shutdown handlers can run while one file is scanned.
        if (++lines % 1000 === 0) await new Promise((r) => setImmediate(r));
        if (shouldStop()) {
          stopped = true;
          break;
        }
      }
      if (stopped) break;
      if (pos < data.length) parts.push(data.subarray(pos));
      await new Promise((r) => setImmediate(r)); // yield between chunks
    }
  } finally {
    await f.close();
    // Also on an error: the lines before it are stored, so do not parse them again.
    if (done !== saved) store.setOffset(path, done);
  }
}
