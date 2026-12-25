import { ApiError, setIgnored } from "./api.js";
import type { Dash } from "./dashboard-model.js";
import { baseName } from "./html.js";
import type { State } from "./screen.js";

/** What to merge into the state once the daemon has answered. */
export async function changeIgnore(
  path: string,
  ignored: boolean,
): Promise<Partial<State>> {
  try {
    await setIgnored(path, ignored);
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    const what = ignored ? "ignore" : "stop ignoring";
    return {
      done: "",
      ignoreError: { ignored, message: `Could not ${what}: ${err.message}` },
    };
  }
  return {
    done: ignored
      ? `Done. I no longer show or count ${baseName(path)}. You can undo this under Ignored folders.`
      : `Done. I count ${path} again.`,
    doneKind: ignored ? "ignored" : "stopped",
    picked: null,
    ignoreError: undefined,
  };
}

/** The dashboard's directory leaves the page, even if the next read fails. */
export function dropDirectory(
  { sessions, usage }: Dash,
  path: string,
): Partial<Dash> {
  return {
    sessions: sessions?.filter((s) => s.path !== path) ?? null,
    usage: usage && {
      ...usage,
      directories: usage.directories.filter((d) => d.path !== path),
    },
    picked: null,
    done: { directory: path, ignored: true },
  };
}

/** The dashboard's selectors for the focus after "Ignore": the first that exists. */
export function focusTargets(
  { usage, days }: Dash,
  path: string,
  fromBubble: boolean,
  quote: (attr: string, value: string) => string,
): string[] {
  if (fromBubble) return ["#answers [data-pick]", "#needs h1"];
  const paths = usage?.directories.map((d) => d.path) ?? [];
  const next = paths[paths.indexOf(path) + 1];
  return [
    ...(next === undefined
      ? []
      : [`#usage ${quote("name", `assign:${next}`)}`]),
    // The key of the Unassigned row, see `row` in usage-view.ts.
    `#usage ${quote("data-key", '[""]')} > summary`,
    `#usage ${quote("data-act", `days:${days}`)}`,
  ];
}

/** Where focus goes once the row is gone. Empty means "Add project". */
export type Focus = { row?: string; act?: string; next?: true };

/** Call it before the change, while the row is still listed. */
export function focusAfter(
  { folders, config }: State,
  path: string,
  ignored: boolean,
  fromBubble: boolean,
): Focus {
  if (fromBubble) return { next: true };
  const paths = ignored
    ? folders.map((f) => f.path)
    : (config.ignoredPaths ?? []);
  const next = paths[paths.indexOf(path) + 1];
  if (next === undefined) return {};
  return ignored ? { row: `folder:${next}` } : { act: `unignore:${next}` };
}
