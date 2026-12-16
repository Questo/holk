import { request } from "node:http";
import type { HookKind, HookPost } from "@holk/shared";

const EVENT_KINDS: Record<string, HookKind> = {
  SessionStart: "session.started",
  SessionEnd: "session.stopped",
  UserPromptSubmit: "session.prompt",
  Stop: "session.idle",
};

const WAITING_TYPES = ["permission_prompt", "elicitation_dialog"];

function parsePort(arg: string | undefined): number | null {
  if (arg === undefined || !/^\d+$/.test(arg)) return null;
  const port = Number(arg);
  return port >= 1 && port <= 65535 ? port : null;
}

function mapInput(raw: string): HookPost | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const o = data as Record<string, unknown>;
  const { session_id: sessionId, cwd } = o;
  if (typeof sessionId !== "string" || !sessionId) return null;
  if (typeof cwd !== "string" || !cwd) return null;
  const name = o.hook_event_name;
  let kind: HookKind | undefined;
  if (name === "Notification") {
    if (WAITING_TYPES.includes(o.notification_type as string)) {
      kind = "session.waiting";
    }
  } else if (typeof name === "string" && Object.hasOwn(EVENT_KINDS, name)) {
    kind = EVENT_KINDS[name];
  }
  return kind ? { kind, sessionId, cwd } : null;
}

async function readAll(stdin: AsyncIterable<string | Uint8Array>) {
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  for await (const c of stdin) {
    chunks.push(
      typeof c === "string" ? c : decoder.decode(c, { stream: true }),
    );
  }
  return chunks.join("");
}

function post(port: number, body: HookPost, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const data = JSON.stringify(body);
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/hook",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(data),
        },
        signal,
      },
      (res) => {
        res.resume();
        res.on("end", resolve);
        res.on("error", () => resolve());
      },
    );
    req.on("error", () => resolve());
    req.end(data);
  });
}

/** Never throws, never prints. Resolves within `timeoutMs`. 650 ms leaves room for Node startup under the 1 s process limit. */
export async function run(
  argv: string[],
  stdin: AsyncIterable<string | Uint8Array>,
  timeoutMs = 650,
): Promise<void> {
  const port = parsePort(argv[0]);
  if (port === null) return;
  const abort = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve();
    }, timeoutMs);
  });
  const work = (async () => {
    const body = mapInput(await readAll(stdin));
    if (body) await post(port, body, abort.signal);
  })().catch(() => {});
  await Promise.race([work, timeout]);
  clearTimeout(timer);
}
