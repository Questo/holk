import type { Dirent } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "./log.js";
import { parseLogLine } from "./parse-log-line.js";
import type { Store } from "./store.js";

type ScanStore = Pick<Store, "append" | "getOffset" | "setOffset">;

// A scan that is still running makes a second call return at once.
const running = new WeakSet<object>();

export async function scanLogs(
  root: string,
  store: ScanStore,
  log: Logger,
  saveRoot: (path: string) => Promise<void>,
): Promise<void> {
  if (running.has(store)) return;
  running.add(store);
  try {
    for (const path of await findLogs(root, log, true)) {
      try {
        await scanFile(path, store, saveRoot);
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
) {
  const f = await open(path, "r");
  let buf: Buffer;
  let start = store.getOffset(path);
  try {
    const { size } = await f.stat();
    if (size < start) start = 0;
    // shortcut: reads the whole new part at once; chunk it if one scan grows too big.
    buf = Buffer.alloc(size - start);
    const { bytesRead } = await f.read(buf, 0, buf.length, start);
    buf = buf.subarray(0, bytesRead);
  } finally {
    await f.close();
  }
  const end = buf.lastIndexOf(0x0a) + 1; // bytes up to the last complete line
  for (const l of buf.subarray(0, end).toString("utf8").split("\n")) {
    const event = parseLogLine(l);
    if (!event) continue;
    store.append(event);
    if (event.path !== null) await saveRoot(event.path);
  }
  if (start + end !== store.getOffset(path)) store.setOffset(path, start + end);
}
