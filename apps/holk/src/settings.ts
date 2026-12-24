import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

export interface Hook {
  command: string;
  args: string[];
}
export interface HookChange {
  event: string;
  hook: unknown;
}
export interface Plan {
  text: string | undefined;
  removed: HookChange[];
  added: HookChange[];
}

type Json = Record<string, unknown>;
type Group = Json & { hooks: unknown[] };

const EVENTS = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "Stop",
  "Notification",
];
const HOLK_HOOK = /(^|[\\/\s"'])holk[\\/]dist[\\/]hook\.js(?![\w.])/;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHolk(hook: unknown): boolean {
  if (!isObject(hook) || hook.type !== "command") return false;
  const args = Array.isArray(hook.args) ? hook.args : [];
  return [hook.command, ...args].some(
    (part) => typeof part === "string" && HOLK_HOOK.test(part),
  );
}

function groups(event: string, list: unknown): Group[] {
  if (
    !Array.isArray(list) ||
    !list.every((g) => isObject(g) && Array.isArray(g.hooks))
  ) {
    throw new Error(`invalid settings: hooks.${event}`);
  }
  return list;
}

/** Pure. `hook` undefined means remove only. `current` undefined means no file. */
export function planHooks(
  current: string | undefined,
  hook: Hook | undefined,
): Plan {
  const root: unknown = JSON.parse(current ?? "{}");
  if (!isObject(root)) throw new Error("invalid settings: not an object");
  const hooks = root.hooks === undefined ? {} : root.hooks;
  if (!isObject(hooks)) throw new Error("invalid settings: hooks");

  const entry = hook && { type: "command", ...hook, timeout: 2 };
  const removed: HookChange[] = [];
  const added: HookChange[] = [];

  for (const event of new Set([
    ...Object.keys(hooks),
    ...(entry ? EVENTS : []),
  ])) {
    const list = groups(event, hooks[event] ?? []);
    const found = list.flatMap((group) =>
      group.hooks.filter(isHolk).map((h) => ({ group, h })),
    );
    const wanted = entry !== undefined && EVENTS.includes(event);
    const [first] = found;
    if (
      wanted &&
      found.length === 1 &&
      first?.group.matcher === undefined &&
      isDeepStrictEqual(first?.h, entry)
    ) {
      continue;
    }
    if (!wanted && found.length === 0) continue;

    const kept = list.filter((group) => {
      const rest = group.hooks.filter((h) => !isHolk(h));
      const emptied = rest.length === 0 && group.hooks.length > 0;
      group.hooks = rest;
      return !emptied;
    });
    removed.push(...found.map(({ h }) => ({ event, hook: h })));
    if (wanted) {
      kept.push({ hooks: [entry] });
      added.push({ event, hook: entry });
    }
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
  }

  if (removed.length === 0 && added.length === 0) {
    return { text: undefined, removed, added };
  }
  if (Object.keys(hooks).length > 0) root.hooks = hooks;
  else delete root.hooks;
  return { text: `${JSON.stringify(root, null, 2)}\n`, removed, added };
}

const isMissing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

/** undefined if the file is missing. */
export function readSettings(path: string): string | undefined {
  try {
    // A FIFO would block the read forever.
    if (!statSync(path).isFile()) throw new Error(`not a file: ${path}`);
    return readFileSync(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** The file behind `path`, also when a symlink points to nothing yet. */
function linkTarget(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  let link: string;
  try {
    link = readlinkSync(path);
  } catch (error) {
    if (isMissing(error)) return path;
    throw error;
  }
  return linkTarget(resolve(realpathSync(dirname(path)), link));
}

/** Throws, and writes nothing, if the file no longer equals `expected`. */
export function writeSettings(
  path: string,
  expected: string | undefined,
  text: string,
): void {
  const file = linkTarget(path);
  mkdirSync(dirname(file), { recursive: true });
  const stats = statSync(file, { throwIfNoEntry: false });
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, text);
      fchmodSync(fd, stats ? stats.mode & 0o7777 : 0o600);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // Checked last, to keep the window before the rename small.
    if (readSettings(file) !== expected) {
      throw new Error(`${path} changed, not written`);
    }
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
