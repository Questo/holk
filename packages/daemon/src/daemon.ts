import { homedir } from "node:os";
import { join } from "node:path";
import type { CreateProvider } from "@holk/shared";
import { assignPath } from "./assign.js";
import { type Config, loadConfig } from "./config.js";
import { configSummary, createLogger } from "./log.js";
import { scanLogs } from "./log-reader.js";
import { type Notify, notifyNew } from "./notify.js";
import { createPoller } from "./poller.js";
import { createRootSaver } from "./projects.js";
import { deleteEntry, ignorePath, saveConfig } from "./save.js";
import { startServer } from "./server.js";
import { openStore } from "./store.js";
import { createTokenChecker, type Keyring } from "./tokens.js";
import { readWebFiles } from "./web-files.js";

export type DaemonOptions = {
  configPath: string;
  dbPath: string;
  version: string;
  logWrite?: (line: string) => void;
  /** Default: <home>/.claude/projects */
  logsDir?: string;
  /** Default: 2000. Tests use a short value. */
  scanIntervalMs?: number;
  /** Without one, a save with a token gives 503. */
  keyring?: Keyring;
  /** Without one, saved tokens stay `unchecked`. */
  createProvider?: CreateProvider;
  /** The built web app. Without one, `/` shows a placeholder page. */
  webDir?: string;
  /** Without one, nothing notifies. */
  notify?: Notify;
};
export type Daemon = {
  port: number;
  /** The same store write as POST /api/read. Never throws. */
  markRead: (id: string) => void;
  /** Resolves when the server and the store are closed. */
  stopped: Promise<void>;
  close: () => Promise<void>;
};

export async function startDaemon(o: DaemonOptions): Promise<Daemon> {
  let config = loadConfig(o.configPath);
  const log = createLogger(config.logLevel, o.logWrite);
  // Before the store opens, so a bad folder leaves nothing to close.
  const webFiles = o.webDir === undefined ? undefined : readWebFiles(o.webDir);
  const store = openStore(o.dbPath);
  let server: Awaited<ReturnType<typeof startServer>>;
  let stop: () => Promise<void> = async () => {};
  const saveRoot = createRootSaver(store);
  const checker = createTokenChecker(log, o.createProvider);
  const poller = createPoller(
    log,
    store,
    checker.states,
    o.keyring,
    o.createProvider,
    o.notify &&
      ((ids) =>
        notifyNew(ids, {
          store,
          config,
          // Set: the poller starts only after the server is up.
          url: `http://127.0.0.1:${server.port}/`,
          notify: o.notify as Notify,
          log,
        })),
  );
  /** A token state belongs to one organization, so a changed one forgets it. */
  const swapConfig = (next: Config) => {
    const connections = (c: Config) =>
      c.clients.flatMap((client) => client.connections ?? []);
    const organizations = new Map(
      connections(next).map((n) => [n.id, n.organization]),
    );
    for (const n of connections(config)) {
      if (organizations.get(n.id) !== n.organization) checker.forget(n.id);
    }
    config = next;
  };
  const logsDir = o.logsDir ?? join(homedir(), ".claude", "projects");
  let inFlight: Promise<void> | undefined;
  let closing = false;
  // Work that uses the store after its request or response. Shutdown waits for it.
  const pending = new Set<Promise<unknown>>();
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
          checker.close();
          poller.close();
          clearInterval(timer);
          await server?.close();
          await inFlight;
          await Promise.allSettled(pending);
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
      webFiles,
      getConfig: () => config,
      // Empty at start, so every connection is `unchecked`.
      tokenStates: checker.states,
      failedRepos: () => poller.failedRepos(),
      onHook: (e) => store.append(e),
      onHookSent: (cwd) => {
        const p = saveRoot(cwd)
          .catch(() => {})
          .finally(() => pending.delete(p));
        pending.add(p);
      },
      onShutdown: () => void stop().catch(() => {}),
      onAssign: (path, projectId) => {
        const p = assignPath(o.configPath, store, path, projectId).then((r) => {
          const { config: next, ...rule } = r;
          // updateConfig is a queue and re-reads the file, so the last swap holds all rules.
          swapConfig(next);
          poller.sync(config);
          return rule;
        });
        pending.add(p);
        return p.finally(() => pending.delete(p));
      },
      onSave: (body) => {
        const p = saveConfig(
          o.configPath,
          store,
          body,
          o.keyring,
          checker.lost,
        ).then((next) => {
          swapConfig(next);
          poller.sync(
            next,
            body.tokens?.map((t) => t.id),
          );
          return () => body.tokens?.forEach(checker.check);
        });
        pending.add(p);
        return p.finally(() => pending.delete(p));
      },
      onIgnore: (body) => {
        const p = ignorePath(o.configPath, body).then((next) => {
          swapConfig(next);
          // The write re-reads the file, so a hand edit can change the projects.
          poller.sync(next);
        });
        pending.add(p);
        return p.finally(() => pending.delete(p));
      },
      onDelete: (body) => {
        // swapConfig also drops the token states of a removed connection.
        const p = deleteEntry(o.configPath, body, o.keyring, checker.lost).then(
          swapConfig,
        );
        pending.add(p);
        return p.finally(() => pending.delete(p));
      },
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
    poller.sync(config);
  }
  log.info(`started ${configSummary(config)}`);
  const markRead = (id: string) => {
    try {
      store.markRead(id);
    } catch (e) {
      log.warn(`mark read failed: ${(e as Error).message}`);
    }
  };
  return { port: server.port, markRead, stopped, close: stop };
}
