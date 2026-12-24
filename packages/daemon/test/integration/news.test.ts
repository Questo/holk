import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HolkEvent } from "@holk/shared";
import { afterAll, expect, it } from "vitest";
import { MIGRATIONS, openStore } from "../../src/store.js";

const dir = mkdtempSync(join(tmpdir(), "holk-news-int-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const pr = (kind: string, time: number, itemId = "7") =>
  ({
    time,
    kind,
    itemId,
    path: null,
    repo: "org/proj/repo",
    branch: null,
    dedupKey: `${kind}:${itemId}:${time}`,
    payload: { forMe: kind !== "pr.closed", title: "t" },
  }) as unknown as HolkEvent;

it("upgrades a filled version 3 file, then keeps read state across reopen", () => {
  const path = join(dir, "v3.db");
  openStore(path, MIGRATIONS.slice(0, 3)).close();
  const old = new DatabaseSync(path);
  old.exec(`INSERT INTO events (time,kind,item_id,repo,payload) VALUES
    (5,'pr.comment','7','org/proj/repo','{"forMe":true}')`);
  old.close();

  const first = openStore(path);
  expect(first.pragma("user_version")).toEqual(4);
  expect(first.news(0, 0)).toMatchObject([{ id: "1", read: false }]);
  const bak = new DatabaseSync(`${path}.bak`);
  expect(bak.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({
    n: 1,
  });
  expect(
    bak.prepare("SELECT 1 FROM sqlite_master WHERE name='read_events'").all(),
  ).toEqual([]);
  bak.close();

  first.appendAll([
    pr("pr.review_requested", 10),
    pr("pr.closed", 11),
    pr("pr.mention", 12),
  ]);
  first.markRead("4");
  // An id past the safe integer range must be a no-op too.
  first.markRead("99999999999999999999");
  first.close();

  const second = openStore(path);
  expect(second.news(0, 0).map((r) => [r.id, r.read])).toEqual([
    ["4", true],
    ["2", true],
    ["1", false],
  ]);
  // Read rows follow readFrom, unread rows follow unreadFrom.
  expect(second.news(0, 100).map((r) => r.id)).toEqual(["1"]);
  expect(second.news(100, 0).map((r) => r.id)).toEqual(["4", "2"]);
  expect(second.count()).toEqual(4);
  second.close();
  expect(readFileSync(`${path}.bak`).length).toBeGreaterThan(0);
});
