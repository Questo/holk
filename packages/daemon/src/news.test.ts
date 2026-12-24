import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HolkEvent } from "@holk/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config } from "./config.js";
import { newsItems } from "./news.js";
import { openStore, type Store } from "./store.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;

let dir: string;
let store: Store;
let n = 0;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "holk-news-"));
  store = openStore(join(dir, "s.db"));
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const add = (
  time: number,
  { kind = "pr.comment", repo = "org/p/r", payload = {} } = {},
) =>
  store.append({
    kind,
    time,
    itemId: "1",
    path: null,
    repo,
    branch: null,
    dedupKey: `${n++}`,
    payload: {
      title: "t",
      author: "a",
      url: "u",
      forMe: true,
      excerpt: "secret text",
      ...payload,
    },
  } as unknown as HolkEvent);

const project = (id: string, clientId: string, connectionId: string) => ({
  id,
  clientId,
  name: id,
  paths: [{ path: `/w/${id}`, connectionId, repo: "p/r" }],
});
const config = {
  clients: [
    { id: "c1", connections: [{ id: "n1", organization: "org" }] },
    { id: "c2", connections: [{ id: "n2", organization: "org" }] },
    { id: "c3", connections: [{ id: "n3", organization: "other" }] },
  ],
  projects: [
    { id: "bare", clientId: "c1", name: "bare" },
    project("p3", "c3", "n3"),
    project("p1", "c1", "n1"),
    project("p2", "c2", "n2"),
  ],
} as unknown as Config;

describe("newsItems", () => {
  it("builds items with the listed keys only, vote for pr.vote only", () => {
    add(NOW - 2);
    add(NOW - 1, { kind: "pr.vote", payload: { vote: "approved" } });
    const rest = {
      title: "t",
      author: "a",
      url: "u",
      repo: "org/p/r",
      clientId: "c1",
      projectId: "p1",
      read: false,
    };
    expect(newsItems(store, config, NOW)).toStrictEqual([
      {
        id: "2",
        kind: "pr.vote",
        time: NOW - 1,
        ...rest,
        vote: "approved",
      },
      { id: "1", kind: "pr.comment", time: NOW - 2, ...rest },
    ]);
  });

  it("keeps unread items for 14 days and read items for 7 days", () => {
    add(NOW - 14 * DAY);
    add(NOW - 14 * DAY - 1);
    add(NOW - 7 * DAY);
    add(NOW - 7 * DAY - 1);
    store.markRead("3");
    store.markRead("4");
    expect(newsItems(store, config, NOW)).toMatchObject([
      { id: "3", read: true },
      { id: "1", read: false },
    ]);
  });

  it("leaves out an event that matches no project", () => {
    add(NOW, { repo: "org/p/unknown" });
    add(NOW, { repo: "nobody/p/r" });
    add(NOW);
    expect(newsItems(store, config, NOW)).toMatchObject([{ id: "3" }]);
  });

  it("gives an empty list with no events", () => {
    expect(newsItems(store, config, NOW)).toEqual([]);
  });
});
