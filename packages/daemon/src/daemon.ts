import { loadConfig } from "./config.js";
import { configSummary, createLogger } from "./log.js";
import { startServer } from "./server.js";
import { openStore } from "./store.js";

export type DaemonOptions = {
  configPath: string;
  dbPath: string;
  version: string;
  logWrite?: (line: string) => void;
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
  const stopped = new Promise<void>((resolve) => {
    let p: Promise<void> | undefined;
    stop = () =>
      (p ??= (async () => {
        try {
          await server?.close();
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
      onShutdown: () => void stop().catch(() => {}),
    });
  } catch (e) {
    store.close();
    throw e;
  }
  log.info(`started ${configSummary(config)}`);
  return { port: server.port, stopped, close: stop };
}
