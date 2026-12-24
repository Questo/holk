import type { CreateProvider, Provider } from "@holk/shared";
import type { Config } from "./config.js";
import type { Logger } from "./log.js";
import type { TokenState } from "./server.js";
import type { Store } from "./store.js";
import type { Keyring } from "./tokens.js";

type Target = {
  id: string;
  organization: string;
  repo: string;
  seconds: number;
};
type Pair = Target & {
  /** For the back-off. */
  failures: number;
  /** Polls in a row that read nothing. A missing token counts as two. */
  unread: number;
  /** Aborted when the pair is removed. */
  abort: AbortController;
  /** Set while the pair waits for its next poll. */
  timer?: NodeJS.Timeout;
};

/** The longest delay that `setTimeout` takes. */
const MAX_DELAY_MS = 2 ** 31 - 1;
const MAX_BACK_OFF_S = 30 * 60;
/** For clock differences. */
const SINCE_MARGIN_MS = 10 * 60_000;

/** The pairs that the config asks for. */
function targets(config: Config): Map<string, Target> {
  const wanted = new Map<string, Target>();
  for (const project of config.projects) {
    const client = config.clients.find((c) => c.id === project.clientId);
    for (const { connectionId, repo } of project.paths ?? []) {
      const n = client?.connections?.find((n) => n.id === connectionId);
      if (!n || !repo) continue;
      // With the organization, so a new one gives a new pair.
      const key = JSON.stringify([n.id, n.organization, repo]);
      const seconds = Math.min(
        project.pollSeconds ?? 120,
        wanted.get(key)?.seconds ?? Number.POSITIVE_INFINITY,
      );
      wanted.set(key, {
        id: n.id,
        organization: n.organization,
        repo,
        seconds: Math.max(30, seconds),
      });
    }
  }
  return wanted;
}

/** Polls each connection and repository of the config on a timer. */
export function createPoller(
  log: Logger,
  store: Pick<Store, "newestPrTime" | "appendAll">,
  states: Map<string, TokenState>,
  keyring?: Keyring,
  createProvider?: CreateProvider,
  /** Gets the ids that one poll stored. It must not throw. */
  onStored?: (ids: string[]) => void,
) {
  const pairs = new Map<string, Pair>();
  // One instance per connection, for as long as its token and organization stay.
  const providers = new Map<
    string,
    { token: string; organization: string; provider: Provider }
  >();
  // The last poll of each connection, so that the next one waits for it.
  const queues = new Map<string, Promise<void>>();
  let closed = false;

  function providerFor(p: Pair, token: string, create: CreateProvider) {
    let c = providers.get(p.id);
    if (c?.token !== token || c.organization !== p.organization) {
      c = {
        token,
        organization: p.organization,
        provider: create(p.organization, token),
      };
      providers.set(p.id, c);
    }
    return c.provider;
  }

  const warn = (p: Pair, message: string) =>
    log.warn(`poll failed: ${p.id} ${p.repo}: ${message}`);

  async function poll(p: Pair, keys: Keyring, create: CreateProvider) {
    const { signal } = p.abort;
    const fail = (message: string) => {
      p.failures++;
      p.unread++;
      warn(p, message);
    };
    let token: string | undefined;
    try {
      token = await keys.get(p.id);
    } catch {
      if (signal.aborted) return;
      states.set(p.id, "unchecked");
      // Not the error text: it can hold the token.
      fail("the keyring is not available");
      return;
    }
    if (signal.aborted) return;
    if (!token) {
      states.set(p.id, "missing");
      p.unread = 2;
      log.debug(`polled ${p.id} ${p.repo}: 0 events, no token`);
      return;
    }
    if (states.get(p.id) === "missing") states.delete(p.id);
    let inStore = true;
    try {
      const newest = store.newestPrTime(`${p.organization}/${p.repo}`);
      const since = (newest ?? Date.now()) - SINCE_MARGIN_MS;
      inStore = false;
      const provider = providerFor(p, token, create);
      const result = await provider.poll(p.repo, since, signal);
      if (signal.aborted) return;
      if (!result.ok) {
        if (result.reason === "refused") states.set(p.id, "refused");
        fail(result.message.replaceAll(token, "***"));
        return;
      }
      states.set(p.id, "ok");
      inStore = true;
      const ids = store.appendAll(result.events);
      p.failures = 0;
      p.unread = 0;
      onStored?.(ids);
      log.debug(`polled ${p.id} ${p.repo}: ${result.events.length} events`);
    } catch (e) {
      if (signal.aborted) return;
      // A provider error text can hold the token, also encoded.
      fail(inStore ? (e as Error).message : "the provider threw an error");
    }
  }

  function run(p: Pair, keys: Keyring, create: CreateProvider) {
    p.timer = undefined;
    const next = (queues.get(p.id) ?? Promise.resolve()).then(async () => {
      if (p.abort.signal.aborted) return;
      await poll(p, keys, create);
      if (!p.abort.signal.aborted) schedule(p, keys, create);
    });
    queues.set(p.id, next);
  }

  function schedule(p: Pair, keys: Keyring, create: CreateProvider) {
    // Doubled per failure up to the cap, but never shorter than `pollSeconds`.
    const backOff = Math.min(p.seconds * 2 ** p.failures, MAX_BACK_OFF_S);
    p.timer = setTimeout(
      () => run(p, keys, create),
      Math.min(Math.max(p.seconds, backOff) * 1000, MAX_DELAY_MS),
    );
  }

  const remove = (key: string, p: Pair) => {
    p.abort.abort();
    clearTimeout(p.timer);
    pairs.delete(key);
  };

  return {
    /** `newTokens` holds the connections whose pairs start again. */
    sync(config: Config, newTokens: string[] = []) {
      if (closed || !keyring || !createProvider) return;
      const wanted = targets(config);
      for (const [key, p] of pairs) {
        if (!wanted.has(key) || newTokens.includes(p.id)) remove(key, p);
      }
      for (const [key, target] of wanted) {
        const old = pairs.get(key);
        if (!old) {
          const abort = new AbortController();
          const p = { ...target, failures: 0, unread: 0, abort };
          pairs.set(key, p);
          run(p, keyring, createProvider);
        } else if (old.seconds !== target.seconds) {
          old.seconds = target.seconds;
          if (old.timer) {
            clearTimeout(old.timer);
            schedule(old, keyring, createProvider);
          }
        }
      }
    },
    /** `organization/project/repository` of the repos that cannot be read. */
    failedRepos(): string[] {
      const failed = [...pairs.values()].filter((p) => p.unread >= 2);
      return [...new Set(failed.map((p) => `${p.organization}/${p.repo}`))];
    },
    close() {
      closed = true;
      for (const [key, p] of pairs) remove(key, p);
    },
  };
}
