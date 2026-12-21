import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { configSummary, createLogger } from "./log.js";
import { scanLogs } from "./log-reader.js";
import { createRootSaver } from "./projects.js";
import { startServer } from "./server.js";
import { openStore } from "./store.js";

export type DaemonOptions = {
  configPath: string;
  dbPath: string;
  version: string;
  logWrite?: (line: string) => void;
  /** Default: <home>/.claude/projects */
  logsDir?: string;
  /** Default: 2000. Tests use a short value. */
  scanIntervalMs?: number;
};
export type Daemon = {
  port: number;
  /** Resolves when the server and the store are closed. */
  stopped: Promise<void>;
  close: () => Promise<void>;
};

export async function startDaemon(o: DaemonOptions): Promise<Daemon> {
  const config = loadConfig(o.configPath);
  const log = createLogger(config.logLevel, o.logWrite);
  const store = openStore(o.dbPath);
  let server: Awaited<ReturnType<typeof startServer>>;
  let stop: () => Promise<void> = async () => {};
  const saveRoot = createRootSaver(store);
  const logsDir = o.logsDir ?? join(homedir(), ".claude", "projects");
  let inFlight: Promise<void> | undefined;
  let closing = false;
  const lookups = new Set<Promise<void>>();
  const tick = () => {
    if (closing || inFlight) return;
    inFlight = scanLogs(logsDir, store, log, saveRoot, () => closing)
      .catch((e) => log.error(`log reader failed: ${(e as Error).message}`))
      .finally(() => {
        inFlight = undefined;
      });
  };
  let timer: NodeJS.Timeout | undefined;
  const stopped = new Promise<void>((resolve) => {
    let p: Promise<void> | undefined;
    stop = () =>
      (p ??= (async () => {
        try {
          closing = true;
          clearInterval(timer);
          await server?.close();
          await inFlight;
          await Promise.allSettled(lookups);
          store.close();
          log.info("stopped");
        } catch (e) {
          log.error(`shutdown failed: ${(e as Error).message}`);
        } finally {
          resolve();
        }
      })());
  });
  try {
    server = await startServer({
      port: config.port,
      version: o.version,
      log,
      store,
      getConfig: () => config,
      onHook: (e) => store.append(e),
      onHookSent: (cwd) => {
        const p = saveRoot(cwd)
          .catch(() => {})
          .finally(() => lookups.delete(p));
        lookups.add(p);
      },
      onShutdown: () => void stop().catch(() => {}),
    });
  } catch (e) {
    store.close();
    throw e;
  }
  // The timer starts only after the server is up, so a failed start never leaves a scan.
  // The first scan runs in the background so it never delays the server start.
  if (!closing) {
    timer = setInterval(tick, o.scanIntervalMs ?? 2000);
    tick();
  }
  log.info(`started ${configSummary(config)}`);
  return { port: server.port, stopped, close: stop };
}
