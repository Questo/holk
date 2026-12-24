import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { HolkEvent } from "@holk/shared";
import { afterAll, expect, it } from "vitest";
import { openStore } from "../../src/store.js";

const dir = mkdtempSync(join(tmpdir(), "holk-store-int-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ev = (dedupKey: string | null): HolkEvent => ({
  time: 1,
  kind: "session.idle",
  itemId: "s1",
  path: null,
  repo: null,
  branch: null,
  dedupKey,
  payload: { a: 1 },
});

it("the backup holds rows written before the migration", () => {
  const path = join(dir, "a.db");
  const s = openStore(path, ["CREATE TABLE a (x)"]);
  s.close();
  // Real migrations on an existing v1 file are a different schema; use raw rows.
  const raw = new DatabaseSync(path);
  raw.exec("INSERT INTO a VALUES (42)");
  raw.close();
  openStore(path, ["CREATE TABLE a (x)", "CREATE TABLE b (y)"]).close();
  const bak = new DatabaseSync(`${path}.bak`);
  const rows = bak.prepare("SELECT x FROM a").all();
  bak.close();
  expect(rows).toEqual([{ x: 42 }]);
});

it("default migrations: dedup persists across reopen; empty key stays null", () => {
  const path = join(dir, "b.db");
  const s1 = openStore(path);
  s1.append(ev("k"));
  s1.append(ev(""));
  s1.close();
  const s2 = openStore(path);
  s2.append(ev("k"));
  expect(s2.count()).toEqual(2);
  expect(s2.count("dedup_key IS NULL")).toEqual(1);
  s2.close();
});

it("rejects a direct empty-string dedup_key at the schema level", () => {
  const path = join(dir, "c.db");
  openStore(path).close();
  const db = new DatabaseSync(path);
  expect(() =>
    db.exec(
      "INSERT INTO events (time,kind,item_id,payload,dedup_key) VALUES (1,'k','i','{}','')",
    ),
  ).toThrow();
  db.close();
});

it("newer database: throws and leaves the file in its journal mode", () => {
  const path = join(dir, "d.db");
  const raw = new DatabaseSync(path);
  raw.exec("PRAGMA user_version = 99");
  raw.close();
  expect(() => openStore(path)).toThrow(/newer/);
  const chk = new DatabaseSync(path);
  const mode = chk.prepare("PRAGMA journal_mode").get();
  chk.close();
  expect(mode).toEqual({ journal_mode: "delete" });
});

it("failing step: user_version stays, step is rolled back, .bak exists", () => {
  const path = join(dir, "e.db");
  openStore(path, ["CREATE TABLE a (x)"]).close();
  expect(() =>
    openStore(path, [
      "CREATE TABLE a (x)",
      "CREATE TABLE b (y); SELECT nope FROM missing",
    ]),
  ).toThrow();
  const raw = new DatabaseSync(path);
  const v = raw.prepare("PRAGMA user_version").get();
  const t = raw.prepare("SELECT name FROM sqlite_master WHERE name='b'").all();
  raw.close();
  expect(v).toEqual({ user_version: 1 });
  expect(t).toEqual([]);
  expect(existsSync(`${path}.bak`)).toBe(true);
});

it("two processes open the same fresh file at once: both succeed, one table, no .bak", async () => {
  const path = join(dir, "g.db");
  const src = pathToFileURL(
    join(import.meta.dirname, "../../src/store.ts"),
  ).href;
  // Both children spin until the same start time, then open together.
  const start = Date.now() + 1500;
  const code = `
    const { openStore } = await import(${JSON.stringify(src)});
    while (Date.now() < ${start}) {}
    const s = openStore(${JSON.stringify(path)});
    s.append({time:1,kind:"k",itemId:"i",path:null,repo:null,branch:null,dedupKey:null,payload:{}});
    s.close();
  `;
  const run = () =>
    new Promise<{ code: number | null; err: string }>((resolve) => {
      const c = spawn(process.execPath, ["--input-type=module", "-e", code], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      let err = "";
      c.stderr.on("data", (d) => {
        err += d;
      });
      c.on("close", (code) => resolve({ code, err }));
    });
  const results = await Promise.all([run(), run()]);
  expect(results).toEqual([
    { code: 0, err: "" },
    { code: 0, err: "" },
  ]);
  const s = openStore(path);
  expect(s.count()).toEqual(2);
  expect(s.pragma("user_version")).toEqual(4);
  s.close();
  expect(existsSync(`${path}.bak`)).toEqual(false);
}, 20000);

it("new file gets no .bak; fresh open at current version gets none", () => {
  const path = join(dir, "fresh.db");
  openStore(path).close();
  expect(existsSync(`${path}.bak`)).toEqual(false);
  openStore(path).close();
  expect(existsSync(`${path}.bak`)).toEqual(false);
});
