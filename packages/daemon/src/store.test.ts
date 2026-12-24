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

  it("creates log_files and path_roots ", () => {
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
  });

  it("migrates a version 1 database, keeps events and writes a backup", () => {
    const path = newPath();
    const v1 = openStore(path, MIGRATIONS.slice(0, 1));
    v1.append(ev("k1"));
    v1.close();
    const store = openStore(path);
    expect(store.count()).toEqual(1);
    store.close();
    expect(pragma(path, "user_version")).toEqual(4);
    expect(pragma(`${path}.bak`, "user_version")).toEqual(1);
  });
});

describe("migration 3", () => {
  it("creates an index on (kind, item_id, time)", () => {
    const path = newPath();
    openStore(path).close();
    const db = raw(path);
    const rows = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index'")
      .all() as { sql: string | null }[];
    db.close();
    expect(rows.map((r) => r.sql).join()).toMatch(
      /\(\s*kind\s*,\s*item_id\s*,\s*time\s*\)/,
    );
    expect(pragma(path, "user_version")).toEqual(4);
  });

  it("migrates a version 2 database, keeps events and writes a backup", () => {
    const path = newPath();
    const v2 = openStore(path, MIGRATIONS.slice(0, 2));
    v2.append(ev("k1"));
    v2.close();
    const store = openStore(path);
    expect(store.count()).toEqual(1);
    store.close();
    expect(pragma(path, "user_version")).toEqual(4);
    expect(pragma(`${path}.bak`, "user_version")).toEqual(2);
  });
});

describe("migration 4", () => {
  it("adds read_events to a version 3 database, keeps events and writes a backup", () => {
    const path = newPath();
    const v3 = openStore(path, MIGRATIONS.slice(0, 3));
    v3.append(ev("k1"));
    v3.close();
    const store = openStore(path);
    expect(store.count()).toEqual(1);
    store.close();
    const db = raw(path);
    const cols = db.prepare("PRAGMA table_info(read_events)").all();
    db.close();
    expect(cols).toEqual([
      expect.objectContaining({ name: "event_id", pk: 1 }),
    ]);
    expect(pragma(path, "user_version")).toEqual(4);
    expect(pragma(`${path}.bak`, "user_version")).toEqual(3);
  });
});

const prEvent = (
  kind: HolkEvent["kind"],
  time: number,
  { itemId = "1", repo = "o/p/r", forMe = true } = {},
) =>
  ({
    ...ev(null, time),
    kind,
    itemId,
    repo,
    payload: { forMe, title: "t" },
  }) as unknown as HolkEvent;

describe("news", () => {
  it("returns pr.* events for me, newest first, as rows", () => {
    const store = openStore(newPath());
    store.appendAll([
      prEvent("pr.comment", 10),
      prEvent("pr.vote", 30),
      prEvent("pr.mention", 20),
      prEvent("pr.comment", 40, { forMe: false }),
      { ...ev(null, 50), payload: { forMe: true } } as unknown as HolkEvent,
    ]);
    const rows = store.news(0, 0);
    expect(rows.map((r) => r.time)).toEqual([30, 20, 10]);
    expect(rows[0]).toEqual({
      id: "2",
      kind: "pr.vote",
      time: 30,
      repo: "o/p/r",
      payload: { forMe: true, title: "t" },
      read: false,
    });
    store.close();
  });

  it("returns unread rows from unreadFrom, inclusive", () => {
    const store = openStore(newPath());
    store.appendAll([prEvent("pr.comment", 9), prEvent("pr.comment", 10)]);
    expect(store.news(10, 0).map((r) => r.time)).toEqual([10]);
    store.close();
  });

  it("counts a review request on a closed pull request as read", () => {
    const store = openStore(newPath());
    store.appendAll([
      prEvent("pr.review_requested", 10, { itemId: "1" }),
      prEvent("pr.closed", 11, { itemId: "1", forMe: false }),
      prEvent("pr.review_requested", 20, { itemId: "2" }),
      prEvent("pr.closed", 21, {
        itemId: "2",
        repo: "o/p/other",
        forMe: false,
      }),
      prEvent("pr.closed", 22, { itemId: "3", forMe: false }),
      prEvent("pr.comment", 30, { itemId: "1" }),
    ]);
    expect(store.news(0, 0).map((r) => [r.time, r.read])).toEqual([
      [30, false],
      [20, false],
      [10, true],
    ]);
    store.close();
  });

  it("returns read rows from readFrom, inclusive, whatever unreadFrom is", () => {
    const store = openStore(newPath());
    store.appendAll([
      prEvent("pr.review_requested", 9, { itemId: "1" }),
      prEvent("pr.review_requested", 10, { itemId: "2" }),
      prEvent("pr.closed", 11, { itemId: "1", forMe: false }),
      prEvent("pr.closed", 11, { itemId: "2", forMe: false }),
    ]);
    expect(store.news(0, 10).map((r) => r.time)).toEqual([10]);
    expect(store.news(100, 10).map((r) => r.time)).toEqual([10]);
    store.close();
  });
});

describe("markRead", () => {
  const readRows = (path: string) => {
    const db = raw(path);
    const rows = db.prepare("SELECT * FROM read_events").all();
    db.close();
    return rows;
  };

  it("marks the row read and leaves events unchanged", () => {
    const path = newPath();
    const store = openStore(path);
    store.append(prEvent("pr.comment", 10));
    const events = () => {
      const db = raw(path);
      const rows = db.prepare("SELECT * FROM events").all();
      db.close();
      return rows;
    };
    const before = events();
    store.markRead("1");
    expect(store.news(0, 0).map((r) => r.read)).toEqual([true]);
    expect(store.news(0, 11)).toEqual([]);
    expect(events()).toEqual(before);
    store.close();
  });

  it("ignores a second call and unknown or non-numeric ids", () => {
    const path = newPath();
    const store = openStore(path);
    store.append(prEvent("pr.comment", 10));
    store.append(ev(null));
    for (const id of ["1", "1", "2", "99", "abc", "", "1.0", " 1", "1e0"])
      expect(() => store.markRead(id)).not.toThrow();
    expect(readRows(path)).toEqual([{ event_id: 1 }]);
    store.close();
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

describe("appendAll", () => {
  it("skips existing dedup keys and stores the rest", () => {
    const store = openStore(newPath());
    store.append(ev("a"));
    store.appendAll([ev("a", 2), ev("b", 3), ev("b", 4), ev("c", 5)]);
    expect(store.count()).toEqual(3);
    expect(store.count("time IN (1, 3, 5)")).toEqual(3);
    store.close();
  });

  it("stores nothing and throws if one event fails, then still inserts", () => {
    const store = openStore(newPath());
    const bad = { ...ev("bad"), time: null } as unknown as HolkEvent;
    expect(() => store.appendAll([ev("a"), bad, ev("c")])).toThrow(/NOT NULL/);
    expect(store.count()).toEqual(0);
    store.append(ev("d"));
    store.appendAll([ev("e")]);
    expect(store.count()).toEqual(2);
    store.close();
  });

  it("changes nothing for an empty list", () => {
    const store = openStore(newPath());
    store.append(ev("a"));
    expect(store.appendAll([])).toEqual([]);
    expect(store.count()).toEqual(1);
    store.close();
  });

  it("returns the ids of the inserted rows in input order", () => {
    const store = openStore(newPath());
    store.append(ev("a"));
    const ids = store.appendAll([
      ev("a"),
      ev("b"),
      ev(null),
      ev("b"),
      ev(""),
      prEvent("pr.comment", 9),
    ]);
    expect(ids).toEqual(["2", "3", "4", "5"]);
    expect(store.news(0, 0).map((r) => r.id)).toEqual([ids[3]]);
    store.close();
  });
});

describe("newestPrTime", () => {
  const pr = (kind: HolkEvent["kind"], repo: string, time: number) =>
    ({ ...ev(null, time), kind, repo }) as HolkEvent;

  it("returns the newest pr.* time of one repo, or null", () => {
    const store = openStore(newPath());
    expect(store.newestPrTime("o/p/r")).toBeNull();
    store.appendAll([
      pr("pr.closed", "o/p/r", 7),
      pr("pr.comment", "o/p/r", 3),
      pr("pr.vote", "o/p/other", 50),
      pr("session.idle", "o/p/r", 90),
    ]);
    expect(store.newestPrTime("o/p/r")).toEqual(7);
    expect(store.newestPrTime("o/p/none")).toBeNull();
    store.close();
  });
});

describe("read queries", () => {
  const e = (
    kind: HolkEvent["kind"],
    itemId: string,
    time: number,
    payload: object = {},
  ) => ({ ...ev(null, time), kind, itemId, payload }) as HolkEvent;
  const msg = (itemId: string, time: number, input = 1) =>
    e("session.message", itemId, time, {
      model: "m",
      input,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
    });

  it("messages: [from, to), only messages, ordered by time then id, parsed", () => {
    const store = openStore(newPath());
    store.append(msg("a", 9));
    store.append(msg("a", 20, 3));
    store.append(msg("b", 10, 1));
    store.append(msg("b", 10, 2));
    store.append(msg("a", 15));
    store.append(e("session.idle", "a", 12));
    store.append(msg("a", 30));
    const r = store.messages(10, 30);
    expect(
      r.map((x) => [x.time, (x.payload as { input: number }).input]),
    ).toEqual([
      [10, 1],
      [10, 2],
      [15, 1],
      [20, 3],
    ]);
    expect(r[0]?.kind).toEqual("session.message");
    expect(r[0]?.itemId).toEqual("b");
    store.close();
  });

  it("messageBefore: last message per session with time < from", () => {
    const store = openStore(newPath());
    store.append(msg("a", 1));
    store.append(msg("a", 5, 7));
    store.append(msg("a", 10));
    store.append(msg("b", 10));
    store.append(msg("c", 3, 4));
    store.append(msg("c", 3, 5));
    store.append(e("session.idle", "b", 2));
    store.append(msg("d", 2));
    const r = store.messageBefore(10, ["a", "b", "c", "x"]);
    expect(
      r
        .map((x) => [x.itemId, x.time, (x.payload as { input: number }).input])
        .sort(),
    ).toEqual([
      ["a", 5, 7],
      ["c", 3, 5],
    ]);
    store.close();
  });

  it("sessionFacts: latest hook and latest time, higher id wins ties", () => {
    const store = openStore(newPath());
    store.append(e("session.started", "a", 1));
    store.append(e("session.prompt", "a", 5));
    store.append(e("session.idle", "a", 5));
    store.append(msg("a", 9));
    store.append(msg("b", 4));
    store.append(e("session.stopped", "c", 2));
    store.append(e("session.waiting", "c", 2));
    store.append(e("pr.vote", "a", 99, {}));
    store.append(e("pr.vote", "p", 7, {}));
    store.append(e("session.idle", "z", 3));
    const f = store.sessionFacts(["a", "b", "c", "p"]);
    expect([...f.keys()].sort()).toEqual(["a", "b", "c"]);
    expect(f.get("a")).toEqual({
      lastHook: { kind: "session.idle", time: 5 },
      lastTime: 9,
    });
    expect(f.get("b")).toEqual({ lastHook: null, lastTime: 4 });
    expect(f.get("c")).toEqual({
      lastHook: { kind: "session.waiting", time: 2 },
      lastTime: 2,
    });
    store.close();
  });

  it("messageBefore: no IDs gives an empty result", () => {
    const store = openStore(newPath());
    store.append(msg("a", 1));
    expect(store.messageBefore(10, [])).toEqual([]);
    store.close();
  });

  it("sessionFacts: no IDs gives an empty map", () => {
    const store = openStore(newPath());
    store.append(e("session.idle", "a", 1));
    expect(store.sessionFacts([]).size).toEqual(0);
    store.close();
  });

  it("hooks: hook kinds only, from included, to excluded, in time order", () => {
    const store = openStore(newPath());
    store.append(e("session.idle", "a", 9));
    store.append(e("session.waiting", "a", 15));
    store.append(e("session.prompt", "a", 10));
    store.append(msg("a", 12));
    store.append(e("pr.comment", "a", 13, {}));
    store.append(e("session.stopped", "a", 20));
    expect(store.hooks(10, 20).map((e) => [e.time, e.kind])).toEqual([
      [10, "session.prompt"],
      [15, "session.waiting"],
    ]);
    store.close();
  });

  it("sessionsInRange: session kinds only, from included, to excluded", () => {
    const store = openStore(newPath());
    store.append(msg("a", 9));
    store.append(e("session.idle", "b", 10));
    store.append(msg("c", 19));
    store.append(msg("c", 15));
    store.append(msg("d", 20));
    store.append(e("pr.vote", "pr1", 12, {}));
    expect(store.sessionsInRange(10, 20).sort()).toEqual(["b", "c"]);
    store.close();
  });
});
