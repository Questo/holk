import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "./run.js";

type Got = { url?: string; method?: string; body: string };

let servers: Server[] = [];
afterEach(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
  servers = [];
});

async function startServer(hang = false) {
  const got: Got[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      got.push({ url: req.url, method: req.method, body });
      if (!hang) res.end("ok");
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { got, port: (server.address() as AddressInfo).port };
}

const input = (o: unknown) => Readable.from([JSON.stringify(o)]);
const base = { session_id: "s1", cwd: "/work/x" };

describe("hook run", () => {
  it.each([
    ["SessionStart", "session.started"],
    ["SessionEnd", "session.stopped"],
    ["UserPromptSubmit", "session.prompt"],
    ["Stop", "session.idle"],
  ])(
    "maps %s to %s and posts only kind, sessionId, cwd",
    async (name, kind) => {
      const { got, port } = await startServer();
      await run(
        [String(port)],
        input({ ...base, hook_event_name: name, prompt: "secret", extra: 1 }),
      );
      expect(got).toHaveLength(1);
      expect(got[0]?.method).toBe("POST");
      expect(got[0]?.url).toBe("/api/hook");
      expect(JSON.parse(got[0]?.body ?? "")).toEqual({
        kind,
        sessionId: "s1",
        cwd: "/work/x",
      });
    },
  );

  it.each(["permission_prompt", "elicitation_dialog"])(
    "posts session.waiting for Notification %s",
    async (t) => {
      const { got, port } = await startServer();
      await run(
        [String(port)],
        input({
          ...base,
          hook_event_name: "Notification",
          notification_type: t,
        }),
      );
      expect(JSON.parse(got[0]?.body ?? "").kind).toBe("session.waiting");
    },
  );

  it("drops other notification types and other events", async () => {
    const { got, port } = await startServer();
    await run(
      [String(port)],
      input({
        ...base,
        hook_event_name: "Notification",
        notification_type: "idle_prompt",
      }),
    );
    await run(
      [String(port)],
      input({ ...base, hook_event_name: "PreToolUse" }),
    );
    await run(
      [String(port)],
      input({ ...base, hook_event_name: "Notification" }),
    );
    expect(got).toHaveLength(0);
  });

  it.each([
    [[]],
    [["abc"]],
    [["0"]],
    [["65536"]],
    [["-1"]],
    [["80x"]],
    [["1.5"]],
  ])("posts nothing for bad port %j", async (argv) => {
    const { got } = await startServer();
    await run(argv, input({ ...base, hook_event_name: "Stop" }));
    expect(got).toHaveLength(0);
  });

  it("posts nothing for bad input", async () => {
    const { got, port } = await startServer();
    const p = [String(port)];
    await run(p, Readable.from(["{not json"]));
    await run(p, Readable.from([]));
    await run(p, Readable.from(["null"]));
    await run(p, input({ cwd: "/x", hook_event_name: "Stop" }));
    await run(p, input({ session_id: "s", hook_event_name: "Stop" }));
    expect(got).toHaveLength(0);
  });

  it("resolves silently when the daemon is down", async () => {
    const { port } = await startServer();
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
    servers = [];
    await expect(
      run([String(port)], input({ ...base, hook_event_name: "Stop" })),
    ).resolves.toBeUndefined();
  });

  it("quits within 1 second when stdin never closes", async () => {
    const { port } = await startServer();
    const stdin = new Readable({ read() {} });
    const t = Date.now();
    await run([String(port)], stdin);
    expect(Date.now() - t).toBeLessThan(1300);
    stdin.destroy();
  });

  it("quits within 1 second when the daemon never answers", async () => {
    const { port } = await startServer(true);
    const t = Date.now();
    await run([String(port)], input({ ...base, hook_event_name: "Stop" }));
    expect(Date.now() - t).toBeLessThan(1300);
  });
});

describe("hook process wall time", () => {
  const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));

  function time(args: string[], stdin?: string) {
    return new Promise<number>((resolve, reject) => {
      const t = performance.now();
      const child = spawn(process.execPath, args, {
        stdio: ["pipe", "ignore", "ignore"],
      });
      child.on("error", reject);
      child.on("exit", () => {
        resolve(performance.now() - t);
      });
      if (stdin === undefined) child.stdin.write("");
      else child.stdin.end(stdin);
    });
  }

  // SPEC 7: the hook quits after 1 second. A loaded machine also slows startup, so a run
  // with a bad port (exits at once) alongside it extends the limit by its time above 100 ms.
  // A load spike can still hit one run, so the best of 3 counts; a slow hook fails all 3.
  async function expectUnderLimit(port: number, stdin?: string) {
    let over = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3 && over >= 0; i++) {
      const [hook, startup] = await Promise.all([
        time([entry, String(port)], stdin),
        time([entry, "bad"], ""),
      ]);
      over = Math.min(over, hook - 1000 - Math.max(0, startup - 100));
    }
    expect(over).toBeLessThan(0);
  }

  it("exits under 1 s wall time when stdin never closes", async () => {
    const { port } = await startServer();
    await expectUnderLimit(port);
  });

  it("exits under 1 s wall time when the daemon never answers", async () => {
    const { port } = await startServer(true);
    await expectUnderLimit(
      port,
      JSON.stringify({ ...base, hook_event_name: "Stop" }),
    );
  });
});
