import { describe, expect, it } from "vitest";
import type { Config, Session, UsageRow } from "./api.js";
import { buildUsage } from "./usage-model.js";

const config: Config = {
  mascot: true,
  clients: [{ id: "a", name: "Acme", color: "#111111" }],
  projects: [
    { id: "p1", clientId: "a", name: "Shop", color: "#222222" },
    { id: "p2", clientId: "a", name: "Portal" },
  ],
};

const totals = (n: number, more: Partial<UsageRow> = {}) => ({
  input: n,
  output: n,
  cacheWrite: n,
  cacheRead: n,
  cost: n,
  unpricedModels: [],
  activeMs: n * 10,
  ...more,
});

const row = (
  keys: Pick<UsageRow, "clientId" | "projectId" | "ticket">,
  n: number,
  more: Partial<UsageRow> = {},
): UsageRow => ({ ...keys, ...totals(n, more) });

describe("buildUsage", () => {
  it("nests clients, projects and tickets, each with its own totals", () => {
    const a = { clientId: "a" };
    const p1 = { ...a, projectId: "p1" };
    const p2 = { ...a, projectId: "p2" };
    const tree = buildUsage(
      config,
      [row(a, 10)],
      [row(p1, 7), row(p2, 6)],
      [row({ ...p1, ticket: "T-1" }, 5), row({ ...p2, ticket: "T-2" }, 4)],
      [],
    );
    expect(tree.clients).toEqual([
      {
        ...totals(10),
        key: "a",
        label: "Acme",
        color: "#111111",
        children: [
          {
            ...totals(7),
            key: "p1",
            label: "Shop",
            color: "#222222",
            children: [
              {
                ...totals(5),
                key: "T-1",
                label: "T-1",
                color: "#222222",
                children: [],
              },
            ],
          },
          {
            ...totals(6),
            key: "p2",
            label: "Portal",
            color: "#111111",
            children: [
              {
                ...totals(4),
                key: "T-2",
                label: "T-2",
                color: "#111111",
                children: [],
              },
            ],
          },
        ],
      },
    ]);
  });

  it("totals tokens and cost of the client rows, without active time", () => {
    const tree = buildUsage(
      config,
      [
        row({ clientId: "a" }, 1, { unpricedModels: ["z", "m"] }),
        row({ clientId: null }, 2, { unpricedModels: ["m", "b"] }),
      ],
      [],
      [],
      [],
    );
    expect(tree).toMatchObject({
      tokens: 12,
      cost: 3,
      unpricedModels: ["b", "m", "z"],
    });
    expect(tree).not.toHaveProperty("activeMs");
  });

  it("names the null rows, puts Unassigned last and lists its directories", () => {
    const none = { clientId: null, projectId: null };
    const session = (path: string, more: Partial<Session> = {}): Session => ({
      ...totals(1),
      id: path,
      state: "ended",
      path,
      branch: null,
      clientId: null,
      projectId: null,
      ticket: null,
      firstTime: 0,
      lastTime: 0,
      ...more,
    });
    const tree = buildUsage(
      config,
      [row({ clientId: null }, 1), row({ clientId: "a" }, 2)],
      [row(none, 1)],
      [row({ ...none, ticket: null }, 1)],
      [
        session("/y", { unpricedModels: ["z"] }),
        session("/x"),
        session("/y", { cost: 2, unpricedModels: ["b"] }),
        session("/in-a-project", { projectId: "p1" }),
      ],
    );
    expect(tree.clients.map((c) => c.label)).toEqual(["Acme", "Unassigned"]);
    expect(tree.clients[1]).toMatchObject({
      key: "",
      color: "",
      children: [
        { label: "Unassigned", color: "", children: [{ label: "No ticket" }] },
      ],
    });
    expect(tree.directories).toEqual([
      { path: "/x", tokens: 4, cost: 1, unpricedModels: [] },
      { path: "/y", tokens: 8, cost: 3, unpricedModels: ["b", "z"] },
    ]);
  });

  it("handles empty replies, unpriced rows, unknown ids and null paths", () => {
    expect(buildUsage(config, [], [], [], [])).toEqual({
      tokens: 0,
      cost: 0,
      unpricedModels: [],
      clients: [],
      directories: [],
    });
    const unpriced = { cost: null, unpricedModels: ["x"] };
    const gone = { clientId: "gone", projectId: "old" };
    const tree = buildUsage(
      config,
      [row({ clientId: "gone" }, 1, unpriced)],
      [row(gone, 1, unpriced)],
      [],
      [{ ...totals(1, unpriced), path: null, projectId: null } as Session],
    );
    expect(tree.cost).toBeNull();
    expect(tree.clients[0]).toMatchObject({
      label: "gone",
      children: [{ label: "old" }],
    });
    expect(tree.directories).toEqual([]);
  });
});
