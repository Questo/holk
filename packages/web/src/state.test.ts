import { describe, expect, it } from "vitest";
import type { Session } from "./api.js";
import { looseFolders, parseRoute, routeRow, sessionsFrom } from "./state.js";

const session = (
  path: string | null,
  lastTime: number,
  extra: Partial<Session> = {},
) => ({ path, lastTime, branch: null, projectId: null, ...extra }) as Session;

describe("parseRoute", () => {
  it.each([
    ["#add", "add", ""],
    ["#project=%2Fwork%2Fa%20b", "project", "/work/a b"],
    ["#client=c1", "client", "c1"],
    ["#client=c1:k2", "client", "c1:k2"],
    ["#edit=p%201", "edit", "p 1"],
  ])("reads %s", (hash, screen, arg) => {
    expect(parseRoute(hash)).toEqual({ screen, arg });
  });

  it.each([
    "",
    "#",
    "#nope",
    "#nope=1",
    "#project",
    "#project=",
    "#project=%E0",
  ])("shows the list for %j", (hash) => {
    expect(parseRoute(hash)).toEqual({ screen: "list", arg: "" });
  });
});

describe("routeRow", () => {
  it("names the row a form came from", () => {
    expect(routeRow({ screen: "client", arg: "c1:k2" })).toBe("client:c1");
    expect(routeRow({ screen: "project", arg: "/a:b" })).toBe("folder:/a:b");
    expect(routeRow({ screen: "add", arg: "" })).toBe("");
    expect(routeRow({ screen: "edit" as const, arg: "p1" })).toBe("project:p1");
  });
});

describe("loose folders", () => {
  it("reads the last 30 days", () => {
    expect(sessionsFrom(31 * 86_400_000)).toBe(86_400_000);
  });

  it("lists one folder per path without a project, newest first", () => {
    expect(
      looseFolders([
        session("/a", 1, { branch: "old" }),
        session("/b", 2),
        session("/a", 3, { branch: "new" }),
        session("/c", 4, { projectId: "p" }),
        session(null, 5),
      ]),
    ).toEqual([
      { path: "/a", branch: "new", lastTime: 3 },
      { path: "/b", branch: null, lastTime: 2 },
    ]);
  });

  it("is empty without sessions", () => {
    expect(looseFolders([])).toEqual([]);
  });
});
