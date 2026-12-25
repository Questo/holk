import { ApiError, setIgnored } from "./api.js";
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
