import { copyFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { type HolkEvent, KINDS, type Kind, type Payloads } from "@holk/shared";

export type SessionFact = {
  lastHook: { kind: string; time: number } | null;
  lastTime: number;
};

type PrKind = Extract<Kind, `pr.${string}`>;

export type NewsRow = {
  id: string;
  kind: PrKind;
  time: number;
  repo: string | null;
  payload: Payloads[PrKind];
  read: boolean;
};

export type Store = {
  append(event: HolkEvent): void;
  /** Returns the ids of the rows this call inserted, in input order. */
  appendAll(events: HolkEvent[]): string[];
  newestPrTime(repo: string): number | null;
  count(where?: string): number;
  getOffset(path: string): number;
  setOffset(path: string, offset: number): void;
  getRoot(path: string): string | null;
  setRoot(path: string, root: string): void;
  messages(fromMs: number, toMs: number): HolkEvent[];
  messageBefore(fromMs: number, ids: string[]): HolkEvent[];
  hooks(fromMs: number, toMs: number): HolkEvent[];
  sessionFacts(ids: string[]): Map<string, SessionFact>;
  sessionsInRange(fromMs: number, toMs: number): string[];
  news(unreadFrom: number, readFrom: number): NewsRow[];
  markRead(id: string): void;
  pragma(name: string): unknown;
  close(): void;
};

export const MIGRATIONS = [
  `CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    time INTEGER NOT NULL,
    kind TEXT NOT NULL,
    item_id TEXT NOT NULL,
    path TEXT,
    repo TEXT,
    branch TEXT,
    payload TEXT NOT NULL CHECK (json_valid(payload)),
    dedup_key TEXT UNIQUE CHECK (dedup_key <> '')
  )`,
  `CREATE INDEX events_kind_time ON events (kind, time);
  CREATE TABLE log_files (path TEXT PRIMARY KEY, offset INTEGER NOT NULL);
  CREATE TABLE path_roots (path TEXT PRIMARY KEY, root TEXT NOT NULL)`,
  "CREATE INDEX events_kind_item_time ON events (kind, item_id, time)",
  "CREATE TABLE read_events (event_id INTEGER PRIMARY KEY)",
];

const HOOKS = [
  "session.started",
  "session.stopped",
  "session.prompt",
  "session.idle",
  "session.waiting",
];
const SESSION_KINDS = [...HOOKS, "session.message"];
const PR_KINDS = KINDS.filter((k) => k.startsWith("pr."));
const marks = (a: unknown[]) => a.map(() => "?").join(",");
const SELECT =
  "SELECT time, kind, item_id, path, repo, branch, dedup_key, payload FROM events";
const toEvent = (r: Record<string, unknown>) =>
  ({
    time: r.time,
    kind: r.kind,
    itemId: r.item_id,
    path: r.path,
    repo: r.repo,
    branch: r.branch,
    dedupKey: r.dedup_key,
    payload: JSON.parse(r.payload as string),
  }) as HolkEvent;

export function openStore(
  dbPath: string,
  migrations: string[] = MIGRATIONS,
): Store {
  const db = new DatabaseSync(dbPath);
  const get = (name: string) =>
    Object.values(db.prepare(`PRAGMA ${name}`).get() as object)[0];

  try {
    // First, so every later statement waits for a lock instead of failing.
    db.exec("PRAGMA busy_timeout=5000");

    // Check the version before other pragmas: an older holk must not change a newer file.
    const newer = get("user_version") as number;
    if (newer > migrations.length) {
      throw new Error(
        `Database user_version ${newer} is newer; this version of holk supports ≤ ${migrations.length}`,
      );
    }

    // Switching a fresh file to WAL fails at once with SQLITE_BUSY when another
    // process does it too: the busy handler is not used there. Retry.
    // shortcut: polls every 10 ms for 5 s, then rethrows; use a lock file if that is too short.
    const deadline = Date.now() + 5000;
    for (;;) {
      try {
        db.exec("PRAGMA journal_mode=WAL");
        break;
      } catch (e) {
        if ((e as { errcode?: number }).errcode !== 5 || Date.now() > deadline)
          throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    db.exec("PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;");

    // One lock for all pending steps: a concurrent process sees the file either
    // at its old version or fully migrated, never half-built, so it never backs
    // up a half-built file or runs a step twice.
    db.exec("BEGIN IMMEDIATE");
    let step = "";
    try {
      let v = get("user_version") as number;
      // v = 0 holds nothing to save, even if the file already exists.
      if (v > 0 && v < migrations.length) {
        // A checkpoint is not allowed inside a transaction, and the copy needs the WAL
        // flushed. shortcut: events written after the re-lock stay in the WAL, so .bak
        // is an older but consistent snapshot.
        db.exec("COMMIT");
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        db.exec("BEGIN IMMEDIATE");
        v = get("user_version") as number;
        if (v > 0 && v < migrations.length)
          copyFileSync(dbPath, `${dbPath}.bak`);
      }
      for (; v < migrations.length; v++) {
        // A failing step undoes only itself; earlier steps stay committed.
        step = `s${v}`;
        db.exec(`SAVEPOINT ${step}`);
        db.exec(migrations[v] as string);
        db.exec(`PRAGMA user_version = ${v + 1}`);
        db.exec(`RELEASE ${step}`);
        step = "";
      }
      db.exec("COMMIT");
    } catch (e) {
      try {
        if (step) db.exec(`ROLLBACK TO ${step}`);
        db.exec("COMMIT");
      } catch {
        // keep the original error
      }
      throw e;
    }
  } catch (e) {
    db.close();
    throw e;
  }

  // Prepared on first use: test migrations may not create `events`.
  let insert: ReturnType<typeof db.prepare> | undefined;
  const prepare = () =>
    (insert ??= db.prepare(
      `INSERT INTO events (time, kind, item_id, path, repo, branch, payload, dedup_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(dedup_key) DO NOTHING`,
    ));
  const insertEvent = (e: HolkEvent) =>
    // An empty-string key is stored as NULL (SPEC 6).
    prepare().run(
      e.time,
      e.kind,
      e.itemId,
      e.path,
      e.repo,
      e.branch,
      JSON.stringify(e.payload),
      e.dedupKey || null,
    );
  return {
    append(e) {
      insertEvent(e);
    },
    appendAll(events) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const ids: string[] = [];
        for (const e of events) {
          const { changes, lastInsertRowid } = insertEvent(e);
          if (changes) ids.push(String(lastInsertRowid));
        }
        db.exec("COMMIT");
        return ids;
      } catch (e) {
        // Some errors (disk full) already rolled back; keep the original error.
        if (db.isTransaction) db.exec("ROLLBACK");
        throw e;
      }
    },
    newestPrTime: (repo) =>
      (
        db
          .prepare(
            "SELECT MAX(time) AS t FROM events WHERE kind GLOB 'pr.*' AND repo = ?",
          )
          .get(repo) as { t: number | null }
      ).t,
    count(where) {
      const sql = `SELECT COUNT(*) AS n FROM events${where ? ` WHERE ${where}` : ""}`;
      return (db.prepare(sql).get() as { n: number }).n;
    },
    getOffset(path) {
      const row = db
        .prepare("SELECT offset FROM log_files WHERE path = ?")
        .get(path) as { offset: number } | undefined;
      return row?.offset ?? 0;
    },
    setOffset(path, offset) {
      db.prepare(
        "INSERT INTO log_files (path, offset) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET offset = excluded.offset",
      ).run(path, offset);
    },
    getRoot(path) {
      const row = db
        .prepare("SELECT root FROM path_roots WHERE path = ?")
        .get(path) as { root: string } | undefined;
      return row?.root ?? null;
    },
    setRoot(path, root) {
      db.prepare(
        "INSERT INTO path_roots (path, root) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET root = excluded.root",
      ).run(path, root);
    },
    messages: (from, to) =>
      db
        .prepare(
          `${SELECT} WHERE kind = 'session.message' AND time >= ? AND time < ? ORDER BY time, id`,
        )
        .all(from, to)
        .map(toEvent),
    messageBefore(from, ids) {
      if (!ids.length) return [];
      const q = db.prepare(
        `${SELECT} WHERE kind = 'session.message' AND item_id = ? AND time < ?
         ORDER BY time DESC, id DESC LIMIT 1`,
      );
      return ids.flatMap((id) => q.all(id, from).map(toEvent));
    },
    hooks: (from, to) =>
      db
        .prepare(
          `${SELECT} WHERE kind IN (${marks(HOOKS)}) AND time >= ? AND time < ? ORDER BY time, id`,
        )
        .all(...HOOKS, from, to)
        .map(toEvent),
    sessionFacts(ids) {
      const facts = new Map<string, SessionFact>();
      // One query per kind: a single-kind LIMIT 1 uses the (kind, item_id, time) index
      // without a sort. The newest row overall is the newest of the per-kind rows.
      const q = db.prepare(
        `SELECT id, time FROM events WHERE kind = ? AND item_id = ?
         ORDER BY time DESC, id DESC LIMIT 1`,
      );
      type Row = { id: number; time: number };
      const newer = (a: Row | undefined, b: Row | undefined) =>
        !a || (b && (b.time > a.time || (b.time === a.time && b.id > a.id)))
          ? b
          : a;
      for (const id of ids) {
        let last: (Row & { kind?: string }) | undefined;
        let hook: (Row & { kind?: string }) | undefined;
        for (const kind of SESSION_KINDS) {
          const r = q.get(kind, id) as Row | undefined;
          const tagged = r && { ...r, kind };
          last = newer(last, tagged);
          if (HOOKS.includes(kind)) hook = newer(hook, tagged);
        }
        if (!last) continue;
        facts.set(id, {
          lastHook: hook
            ? { kind: hook.kind as string, time: hook.time }
            : null,
          lastTime: last.time,
        });
      }
      return facts;
    },
    sessionsInRange: (from, to) =>
      (
        db
          .prepare(
            `SELECT DISTINCT item_id FROM events
             WHERE kind IN (${marks(SESSION_KINDS)}) AND time >= ? AND time < ?`,
          )
          .all(...SESSION_KINDS, from, to) as { item_id: string }[]
      ).map((r) => r.item_id),
    news: (unreadFrom, readFrom) =>
      db
        .prepare(
          `SELECT * FROM (
             SELECT id, kind, time, repo, payload,
               EXISTS (SELECT 1 FROM read_events r WHERE r.event_id = e.id)
               OR (kind = 'pr.review_requested' AND EXISTS (
                 SELECT 1 FROM events c WHERE c.kind = 'pr.closed'
                   AND c.item_id = e.item_id AND c.repo = e.repo
               )) AS read
             FROM events e
             WHERE kind IN (${marks(PR_KINDS)}) AND time >= ?
               AND json_type(payload, '$.forMe') = 'true'
           ) WHERE time >= CASE WHEN read THEN ? ELSE ? END
           ORDER BY time DESC, id DESC`,
        )
        .all(...PR_KINDS, Math.min(unreadFrom, readFrom), readFrom, unreadFrom)
        .map(
          (r) =>
            ({
              ...r,
              id: String(r.id),
              payload: JSON.parse(r.payload as string),
              read: r.read === 1,
            }) as NewsRow,
        ),
    markRead(id) {
      // The CAST keeps "1.0" or " 1" from matching id 1 by type affinity.
      db.prepare(
        `INSERT OR IGNORE INTO read_events
         SELECT id FROM events WHERE id = ?1 AND CAST(id AS TEXT) = ?1 AND kind GLOB 'pr.*'`,
      ).run(id);
    },
    pragma: get,
    close: () => db.close(),
  };
}
