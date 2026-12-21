import type { HolkEvent } from "@holk/shared";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);

// Missing counts as 0; a negative, non-integer or non-number count is invalid.
function count(v: unknown): number | null {
  if (v === undefined) return 0;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

export function parseLogLine(line: string): HolkEvent | null {
  try {
    const e: unknown = JSON.parse(line);
    if (!isObj(e) || e.type !== "assistant" || !isObj(e.message)) return null;
    const { id, model, usage } = e.message;
    const itemId = str(e.sessionId);
    const dedupKey = str(id);
    const m = str(model);
    const time =
      typeof e.timestamp === "string" ? Date.parse(e.timestamp) : NaN;
    if (!itemId || !dedupKey || !m || !isObj(usage) || Number.isNaN(time)) {
      return null;
    }
    const input = count(usage.input_tokens);
    const output = count(usage.output_tokens);
    const cacheWrite = count(usage.cache_creation_input_tokens);
    const cacheRead = count(usage.cache_read_input_tokens);
    if (
      input === null ||
      output === null ||
      cacheWrite === null ||
      cacheRead === null
    ) {
      return null;
    }
    return {
      kind: "session.message",
      time,
      itemId,
      path: str(e.cwd),
      repo: null,
      branch: str(e.gitBranch),
      dedupKey,
      payload: { model: m, input, output, cacheWrite, cacheRead },
    };
  } catch {
    return null;
  }
}
