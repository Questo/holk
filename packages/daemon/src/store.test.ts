import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HolkEvent } from "@holk/shared";
import { afterAll, describe, expect, it, vi } from "vitest";
import { MIGRATIONS, openStore } from "./store.js";

const dir = mkdtempSync(join(tmpdir(), "holk-store-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const newPath = () => join(dir, `db-${n++}.db`);

function raw(path: string) {
  return new DatabaseSync(path);
}
function pragma(path: string, name: string) {
  const db = raw(path);
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>;
  db.close();
  return Object.values(row)[0];
}

const ev = (dedupKey: string | null, time = 1): HolkEvent => ({
  time,
  kind: "session.idle",
  itemId: "s1",
  path: null,
  repo: null,
  branch: null,
  dedupKey,
  payload: {},
});

describe("openStore pragmas", () => {
  it("sets WAL, synchronous, busy_timeout and foreign_keys", () => {
    const store = openStore(newPath());
    expect(store.pragma("journal_mode")).toEqual("wal");
    expect(store.pragma("synchronous")).toEqual(1); // NORMAL
    expect(store.pragma("busy_timeout")).toEqual(5000);
    expect(store.pragma("foreign_keys")).toEqual(1);
    store.close();
  });
});

describe("migration 1", () => {
  it("creates events", () => {
    const path = newPath();
    openStore(path).close();
    const db = raw(path);
    const cols = db.prepare("PRAGMA table_info(events)").all() as {
      name: string;
      notnull: number;
    }[];
    expect(cols.map((c) => c.name)).toEqual([
      "id",
      "time",
      "kind",
      "item_id",
      "path",
      "repo",
      "branch",
      "payload",
      "dedup_key",
    ]);
    expect(cols.find((c) => c.name === "dedup_key")?.notnull).toEqual(0);
    db.close();
  });
});

describe("migration 2", () => {
  const names = (path: string, type: string) => {
    const db = raw(path);
    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = ?")
      .all(type) as { name: string }[];
    db.close();
    return rows.map((r) => r.name);
  };
  const cols = (path: string, table: string) => {
    const db = raw(path);
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
      type: string;
      notnull: number;
      pk: number;
    }[];
    db.close();
    return rows;
  };

  it("creates an index on events(kind, time)", () => {
    const path = newPath();
    openStore(path).close();
    const db = raw(path);
    const row = db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events' AND sql IS NOT NULL",
      )
      .all() as { sql: string }[];
    db.close();
    expect(row.map((r) => r.sql).join()).toMatch(/\(\s*kind\s*,\s*time\s*\)/);
  });

  it("creates log_files and path_roots and sets user_version 2", () => {
    const path = newPath();
    openStore(path).close();
    expect(names(path, "table")).toEqual(
      expect.arrayContaining(["log_files", "path_roots"]),
    );
    expect(cols(path, "log_files")).toEqual([
      expect.objectContaining({ name: "path", pk: 1 }),
      expect.objectContaining({ name: "offset", type: "INTEGER", notnull: 1 }),
    ]);
    expect(cols(path, "path_roots")).toEqual([
      expect.objectContaining({ name: "path", pk: 1 }),
      expect.objectContaining({ name: "root", type: "TEXT", notnull: 1 }),
    ]);
    expect(pragma(path, "user_version")).toEqual(2);
  });

  it("migrates a version 1 database, keeps events and writes a backup", () => {
    const path = newPath();
    const v1 = openStore(path, MIGRATIONS.slice(0, 1));
    v1.append(ev("k1"));
    v1.close();
    const store = openStore(path);
    expect(store.count()).toEqual(1);
    store.close();
    expect(pragma(path, "user_version")).toEqual(2);
    expect(pragma(`${path}.bak`, "user_version")).toEqual(1);
  });
});

describe("offsets and roots", () => {
  it("returns 0 for an unknown offset and replaces a saved one", () => {
    const store = openStore(newPath());
    expect(store.getOffset("/a.jsonl")).toEqual(0);
    store.setOffset("/a.jsonl", 10);
    expect(store.getOffset("/a.jsonl")).toEqual(10);
    store.setOffset("/a.jsonl", 25);
    expect(store.getOffset("/a.jsonl")).toEqual(25);
    expect(store.getOffset("/b.jsonl")).toEqual(0);
    store.close();
  });

  it("returns null for an unknown root and replaces a saved one", () => {
    const store = openStore(newPath());
    expect(store.getRoot("/a")).toBeNull();
    store.setRoot("/a", "/repo");
    expect(store.getRoot("/a")).toEqual("/repo");
    store.setRoot("/a", "/other");
    expect(store.getRoot("/a")).toEqual("/other");
    store.close();
  });
});

describe("migration safety", () => {
  const good = "CREATE TABLE a (x)";
  const bad = "CREATE TABLE b (x); INSERT INTO missing VALUES (1)";

  it("rolls back a failing step and keeps user_version", () => {
    const path = newPath();
    expect(() => openStore(path, [good, bad]).close()).toThrow();
    expect(pragma(path, "user_version")).toEqual(1);
    const db = raw(path);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE name = 'b'")
      .all();
    db.close();
    expect(tables).toEqual([]);
  });

  it("makes no backup for a new file, however many steps run", () => {
    const path = newPath();
    openStore(path, [good, "CREATE TABLE c (x)"]).close();
    expect(existsSync(`${path}.bak`)).toEqual(false);
  });

  it("keeps version 1 and the v1 schema when the last statement of migration 2 fails", () => {
    const path = newPath();
    const failing = [
      MIGRATIONS[0] as string,
      `${MIGRATIONS[1]}; INSERT INTO missing VALUES (1)`,
    ];
    expect(() => openStore(path, failing).close()).toThrow(/no such table/);
    expect(pragma(path, "user_version")).toEqual(1);
    const db = raw(path);
    const names = (
      db.prepare("SELECT name FROM sqlite_master").all() as { name: string }[]
    ).map((r) => r.name);
    db.close();
    expect(names).toContain("events");
    expect(names).not.toContain("events_kind_time");
    expect(names).not.toContain("log_files");
    expect(names).not.toContain("path_roots");
  });

  it("backs up an existing file before a missing step", () => {
    const path = newPath();
    openStore(path, [good]).close();
    expect(existsSync(`${path}.bak`)).toEqual(false); // new file: no backup
    openStore(path, [good, "CREATE TABLE c (x)"]).close();
    expect(existsSync(`${path}.bak`)).toEqual(true);
    expect(pragma(`${path}.bak`, "user_version")).toEqual(1);
  });

  it("makes no backup when nothing is missing", () => {
    const path = newPath();
    openStore(path, [good]).close();
    openStore(path, [good]).close();
    expect(existsSync(`${path}.bak`)).toEqual(false);
  });

  it("backs up when another process created the file after our start", () => {
    const path = newPath(); // missing now: a startup race, not an old file
    const realExec = DatabaseSync.prototype.exec;
    let raced = false;
    const spy = vi
      .spyOn(DatabaseSync.prototype, "exec")
      .mockImplementation(function (this: DatabaseSync, sql: string) {
        if (!raced && sql.startsWith("BEGIN")) {
          raced = true;
          spy.mockRestore();
          openStore(path, [good]).close();
        }
        return realExec.call(this, sql);
      });
    openStore(path, [good, "CREATE TABLE c (x)"]).close();
    spy.mockRestore();
    expect(pragma(`${path}.bak`, "user_version")).toEqual(1);
  });

  it("closes the handle when the file is not a database", () => {
    const path = newPath();
    writeFileSync(
      path,
      "this is not a sqlite file, just text padding ".repeat(50),
    );
    const close = vi.spyOn(DatabaseSync.prototype, "close");
    expect(() => openStore(path)).toThrow();
    expect(close).toHaveBeenCalledTimes(1);
    close.mockRestore();
  });

  it("rethrows the step error when ROLLBACK itself fails", () => {
    const path = newPath();
    // The step ends the transaction, so the later ROLLBACK has none to undo.
    expect(() => openStore(path, ["COMMIT; SELECT nope FROM missing"])).toThrow(
      /no such table/,
    );
  });

  it("throws a clear error on a newer database", () => {
    const path = newPath();
    openStore(path, [good, "CREATE TABLE c (x)"]).close();
    expect(() => openStore(path, [good])).toThrow(
      /user_version 2.*supports ≤ 1/,
    );
  });

  it("leaves a newer database untouched: no WAL switch, no -wal/-shm files", () => {
    const path = newPath();
    const db = raw(path);
    db.exec("PRAGMA user_version = 2");
    db.close();
    expect(() => openStore(path, [good])).toThrow(/user_version 2/);
    expect(pragma(path, "journal_mode")).toEqual("delete");
    expect(existsSync(`${path}-wal`)).toEqual(false);
    expect(existsSync(`${path}-shm`)).toEqual(false);
  });

  it("survives a concurrent migration after its stale user_version read", () => {
    const path = newPath();
    const other = [good];
    // Another process migrates the file just before our first BEGIN.
    const realExec = DatabaseSync.prototype.exec;
    let raced = false;
    const spy = vi
      .spyOn(DatabaseSync.prototype, "exec")
      .mockImplementation(function (this: DatabaseSync, sql: string) {
        if (!raced && sql.startsWith("BEGIN")) {
          raced = true;
          spy.mockRestore();
          openStore(path, other).close();
        }
        return realExec.call(this, sql);
      });
    let store: ReturnType<typeof openStore> | undefined;
    expect(() => {
      store = openStore(path, other);
    }).not.toThrow();
    spy.mockRestore();
    store?.close();
    expect(raced).toEqual(true);
    expect(pragma(path, "user_version")).toEqual(1);
    expect(existsSync(`${path}.bak`)).toEqual(false);
  });
});

describe("append", () => {
  it("inserts a row and maps fields", () => {
    const path = newPath();
    const store = openStore(path);
    store.append({ ...ev("k1", 5), path: "/p", repo: "r", branch: "b" });
    store.close();
    const db = raw(path);
    const rows = db.prepare("SELECT * FROM events").all();
    db.close();
    expect(rows).toEqual([
      {
        id: 1,
        time: 5,
        kind: "session.idle",
        item_id: "s1",
        path: "/p",
        repo: "r",
        branch: "b",
        payload: "{}",
        dedup_key: "k1",
      },
    ]);
  });

  it("ignores a second insert with the same dedupKey", () => {
    const path = newPath();
    const store = openStore(path);
    store.append(ev("k"));
    store.append(ev("k", 2));
    expect(store.count()).toEqual(1);
    store.close();
  });

  it("inserts all events with a null dedupKey", () => {
    const store = openStore(newPath());
    store.append(ev(null));
    store.append(ev(null));
    store.append(ev(null));
    expect(store.count()).toEqual(3);
    store.close();
  });

  it("throws on an invalid row instead of dropping it", () => {
    const store = openStore(newPath());
    const bad = { ...ev("k"), time: null } as unknown as HolkEvent;
    expect(() => store.append(bad)).toThrow(/NOT NULL/);
    expect(store.count()).toEqual(0);
    store.close();
  });

  // Choice: the store converts "" to null. It never rejects the call.
  it("stores an empty-string dedupKey as null", () => {
    const store = openStore(newPath());
    store.append(ev(""));
    store.append(ev(""));
    expect(store.count()).toEqual(2);
    expect(store.count("dedup_key = ''")).toEqual(0);
    expect(store.count("dedup_key IS NULL")).toEqual(2);
    store.close();
  });
});
