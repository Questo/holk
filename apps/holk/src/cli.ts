import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type DaemonOptions, loadConfig, startDaemon } from "@holk/daemon";
import type {
  findUnit,
  installUnit,
  openUrl,
  planUnit,
  removeUnit,
  startNotifier,
  startTray,
  startUnit,
} from "@holk/os";
import type { CreateProvider } from "@holk/shared";
import { install, uninstall } from "./install.js";

export type Ctx = {
  configDir: string;
  dataDir: string;
  version: string;
  /** The built web app that the daemon serves. */
  webDir: string;
  out: (s: string) => void;
  err: (s: string) => void;
  /** Aborts a running `start`, like SIGINT or SIGTERM. */
  signal?: AbortSignal;
  /** Required, so that a test cannot fall back to the real tray. */
  startTray: typeof startTray;
  /** Required, so that a test cannot open a real browser. */
  openUrl: typeof openUrl;
  /** Required, so that a test cannot show a real notification. */
  startNotifier: typeof startNotifier;
  /** Required, so that a test cannot reach the real keyring. */
  keyring: NonNullable<DaemonOptions["keyring"]>;
  /** Required, so that a test cannot call the real provider. */
  createProvider: CreateProvider;
  // Required, so that a test cannot reach the real settings or systemd.
  /** The Claude Code settings file. */
  settingsPath: string;
  nodePath: string;
  /** The folder with holk.js and hook.js. */
  distDir: string;
  env: Record<string, string | undefined>;
  /** undefined if there is no terminal. */
  ask: (question: string) => Promise<string | undefined>;
  autostart: {
    planUnit: typeof planUnit;
    installUnit: typeof installUnit;
    startUnit: typeof startUnit;
    findUnit: typeof findUnit;
    removeUnit: typeof removeUnit;
  };
  /** How long `install` waits for a daemon to stop or to answer. */
  waitMs?: number;
};

const USAGE = "Usage: holk <start|stop|status|install|uninstall>\n";

async function start(c: Ctx, configPath: string): Promise<number> {
  mkdirSync(c.dataDir, { recursive: true });
  const warn = (m: string) => c.err(`${m}\n`);
  // Before the daemon, which can notify at once. It connects at the first message.
  const notifier = c.startNotifier({
    warn,
    onClick: ({ url, id }) => {
      c.openUrl(url, warn);
      // A summary has no id. A click comes only after a message of the daemon.
      if (id !== undefined) daemon.markRead(id);
    },
  });
  const daemon = await startDaemon({
    notify: (m) => notifier.notify(m),
    configPath,
    dbPath: join(c.dataDir, "holk.db"),
    version: c.version,
    webDir: c.webDir,
    keyring: c.keyring,
    createProvider: c.createProvider,
  });
  c.out(`holk ${c.version} listening on 127.0.0.1:${daemon.port}\n`);
  const close = () => void daemon.close();
  const url = `http://127.0.0.1:${daemon.port}/`;
  const stopTray = c.startTray({
    warn,
    items: [
      { label: "Open dashboard", onClick: () => c.openUrl(url, warn) },
      { label: "Quit", onClick: close },
    ],
  });
  if (c.signal?.aborted) close();
  c.signal?.addEventListener("abort", close, { once: true });
  await daemon.stopped;
  stopTray();
  notifier.stop();
  return 0;
}

const TIMEOUT_MS = 2000;

async function call(
  c: Ctx,
  port: number,
  path: string,
  method: string,
): Promise<Response | undefined> {
  const signals = [AbortSignal.timeout(TIMEOUT_MS)];
  if (c.signal) signals.push(c.signal);
  try {
    return await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      signal: AbortSignal.any(signals),
    });
  } catch {
    c.err(`holk is not running on port ${port} (no reply)\n`);
  }
}

export async function run(argv: string[], c: Ctx): Promise<number> {
  const cmd = argv[0];
  if (
    cmd !== "start" &&
    cmd !== "stop" &&
    cmd !== "status" &&
    cmd !== "install" &&
    cmd !== "uninstall"
  ) {
    c.err(USAGE);
    return 1;
  }
  const configPath = join(c.configDir, "config.json");
  try {
    if (cmd === "start") return await start(c, configPath);
    if (cmd === "install") return await install(c, configPath);
    if (cmd === "uninstall") return await uninstall(c);
    const port = loadConfig(configPath).port;
    const res = await call(c, port, "/api/status", "GET");
    if (!res) return 1;
    const body = res.ok
      ? ((await res.json().catch(() => undefined)) as { name?: unknown } | null)
      : undefined;
    if (body?.name !== "holk") {
      c.err(`The service on port ${port} is not holk\n`);
      return 1;
    }
    if (cmd === "status") {
      c.out(`holk ${(body as { version: string }).version}\n`);
      return 0;
    }
    const stop = await call(c, port, "/api/shutdown", "POST");
    if (!stop) return 1;
    if (!stop.ok) {
      c.err(`holk replied with status ${stop.status}\n`);
      return 1;
    }
    c.out("holk is stopping\n");
    return 0;
  } catch (e) {
    c.err(`${(e as Error).message}\n`);
    return 1;
  }
}
