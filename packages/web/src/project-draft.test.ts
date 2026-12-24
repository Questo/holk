import { describe, expect, it } from "vitest";
import type { Config, Folder, Remote } from "./api.js";
import { COLORS } from "./html.js";
import {
  checkProject,
  draftFromFolder,
  type ProjectDraft,
  toSaveBody,
} from "./project-draft.js";

const config: Config = {
  mascot: true,
  clients: [
    {
      id: "c1",
      name: "Havneby Port",
      color: COLORS.Red,
      connections: [
        { id: "k1", provider: "azure-devops", organization: "havneby" },
      ],
    },
  ],
  projects: [
    {
      id: "p1",
      clientId: "c1",
      name: "Berth planner",
      paths: [{ path: "/work/berth" }],
    },
  ],
};

const folder = (
  remote: Remote | null,
  path = "/work/tide-windows",
): Folder => ({
  path,
  exists: true,
  remote,
});
const azure = (organization: string): Remote => ({
  host: "dev.azure.com",
  organization,
  repo: "Port/tides",
});
const draftOf = (remote: Remote | null, path?: string) =>
  draftFromFolder(folder(remote, path), config);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4/;

describe("draftFromFolder", () => {
  it("chooses the client and connection of a known organization", () => {
    const { draft, words } = draftOf(azure("HavneBy"));
    expect(draft.clientId).toBe("c1");
    expect(draft.paths).toEqual([
      { path: "/work/tide-windows", connectionId: "k1", repo: "Port/tides" },
    ]);
    expect(words).toBe(
      "This is tide-windows from the HavneBy organization. That's Havneby Port, so I filled in the rest.",
    );
  });

  it("sets up a new client for an unknown organization", () => {
    const { draft, words } = draftOf(azure("kornhuset-shop"));
    expect(draft.clientId).toBe("new");
    expect(draft.client).toEqual({
      id: expect.stringMatching(UUID),
      name: "Kornhuset shop",
      color: COLORS.Blue,
      ticketRegex: "[A-Z]+-\\d+",
      connections: [
        {
          id: expect.stringMatching(UUID),
          provider: "azure-devops",
          organization: "kornhuset-shop",
        },
      ],
    });
    expect(draft.paths[0]?.connectionId).toBe(
      draft.client.connections?.[0]?.id,
    );
    expect(words).toBe(
      "I haven't seen the kornhuset-shop organization before, so I set up a new client. It needs a token before I can read pull requests.",
    );
  });

  it.each([
    [
      { host: "github.com" },
      "This one is on github.com. I can only read pull requests from Azure DevOps, but I can count your AI use. Which client is it for?",
    ],
    [
      null,
      "This folder has no git remote, so there are no pull requests to read. I can still count your AI use. Which client is it for?",
    ],
  ])("chooses no client for remote %j", (remote, expected) => {
    const { draft, words } = draftOf(remote);
    expect(draft.clientId).toBe("");
    expect(draft.paths).toEqual([
      { path: "/work/tide-windows", connectionId: "", repo: "" },
    ]);
    expect(words).toBe(expected);
  });

  it("fills in the project fields", () => {
    const { draft } = draftOf(azure("havneby"));
    expect(draft).toMatchObject({
      id: expect.stringMatching(UUID),
      name: "tide-windows",
      color: "",
      ticketRegex: "",
      pollMinutes: "2",
    });
  });

  it.each(["/", "", "C:\\", "/work/<a> & 'b'/", "/work/---"])(
    "gives a draft for the folder %j",
    (path) => {
      expect(draftOf(azure("x"), path).draft.paths[0]?.path).toBe(path);
    },
  );
});

const good = (): ProjectDraft => ({
  ...draftOf(azure("havneby")).draft,
  id: "p2",
});
const messages = (change: Partial<ProjectDraft>) =>
  checkProject({ ...good(), ...change }, config);
const at = (path: string, connectionId = "", repo = "") => ({
  path,
  connectionId,
  repo,
});

describe("checkProject", () => {
  it("accepts a filled draft", () => {
    expect(messages({})).toEqual([]);
  });

  it.each<[Partial<ProjectDraft>, string, string]>([
    [{ name: " " }, "name", "Enter a name."],
    [{ clientId: "" }, "clientId", "Choose a client."],
    [{ paths: [] }, "paths", "Add a folder."],
    [{ paths: [at(" ")] }, "paths.0.path", "Add a folder."],
    [
      { paths: [at("/a"), at("/a/")] },
      "paths.1.path",
      "tide-windows already has this folder.",
    ],
    [
      { paths: [at("/work/berth")] },
      "paths.0.path",
      "Berth planner already has this folder.",
    ],
    ...["", "tides", "a/b/c", "a/ ", "../b"].map(
      (repo): [Partial<ProjectDraft>, string, string] => [
        { paths: [at("/a", "k1", repo)] },
        "paths.0.repo",
        "Enter the repository as project/repository.",
      ],
    ),
    ...["", "0", "-1", "x", "Infinity"].map(
      (pollMinutes): [Partial<ProjectDraft>, string, string] => [
        { pollMinutes },
        "pollMinutes",
        "Enter a number above 0.",
      ],
    ),
    [{ ticketRegex: "(" }, "ticketRegex", "This pattern is not valid."],
  ])("reports %j", (change, field, message) => {
    expect(messages(change)).toEqual([{ field, message }]);
  });

  it("lets a saved project have no folder and keep its own", () => {
    expect(messages({ id: "p1", paths: [] })).toEqual([]);
    expect(messages({ id: "p1", paths: [at("/work/berth")] })).toEqual([]);
  });
});

describe("toSaveBody", () => {
  it("builds a project for a saved client", () => {
    const body = toSaveBody({ ...good(), pollMinutes: "1.5" }, config);
    expect(body).toStrictEqual({
      project: {
        id: "p2",
        clientId: "c1",
        name: "tide-windows",
        pollSeconds: 90,
        paths: [
          {
            path: "/work/tide-windows",
            connectionId: "k1",
            repo: "Port/tides",
          },
        ],
      },
    });
  });

  it("keeps color and pattern, and omits an empty connection and repo", () => {
    const body = toSaveBody(
      {
        ...good(),
        color: COLORS.Teal,
        ticketRegex: "A-\\d",
        paths: [at("/a", "", "old/repo")],
      },
      config,
    );
    expect(body.project).toMatchObject({
      color: COLORS.Teal,
      ticketRegex: "A-\\d",
    });
    expect(body.project?.paths).toStrictEqual([{ path: "/a" }]);
  });

  it("includes a new client and points the project at it", () => {
    const { draft } = draftOf(azure("kornhuset"));
    const body = toSaveBody(draft, config);
    expect(body.client).toEqual(draft.client);
    expect(body.project?.clientId).toBe(draft.client.id);
    expect(body.project?.paths?.[0]?.connectionId).toBe(
      draft.client.connections?.[0]?.id,
    );
  });

  it("omits a connection that the client does not have", () => {
    const body = toSaveBody(
      { ...good(), paths: [at("/a", "gone", "a/b")] },
      config,
    );
    expect(body.project?.paths).toStrictEqual([{ path: "/a" }]);
  });
});
