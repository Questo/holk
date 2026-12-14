import { copyFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { HolkEvent } from "@holk/shared";

export type Store = {
  append(event: HolkEvent): void;
  count(where?: string): number;
  pragma(name: string): unknown;
  close(): void;
};

const MIGRATIONS = [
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
];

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

    // Each step takes the write lock and re-reads user_version inside it, so a
    // concurrent process never runs the same step twice or overwrites the backup.
    let backedUp = false;
    for (;;) {
      // Not allowed inside a transaction. shortcut: events written between this
      // and the lock stay in the WAL, so .bak is an older but consistent snapshot.
      if (!backedUp) db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      db.exec("BEGIN IMMEDIATE");
      try {
        const v = get("user_version") as number;
        if (v >= migrations.length) {
          db.exec("COMMIT");
          break;
        }
        // v = 0 holds nothing to save, even if the file already exists.
        if (v > 0 && !backedUp) {
          copyFileSync(dbPath, `${dbPath}.bak`);
          backedUp = true;
        }
        db.exec(migrations[v] as string);
        db.exec(`PRAGMA user_version = ${v + 1}`);
        db.exec("COMMIT");
      } catch (e) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // keep the original error
        }
        throw e;
      }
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
  return {
    append(e) {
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
    },
    count(where) {
      const sql = `SELECT COUNT(*) AS n FROM events${where ? ` WHERE ${where}` : ""}`;
      return (db.prepare(sql).get() as { n: number }).n;
    },
    pragma: get,
    close: () => db.close(),
  };
}
