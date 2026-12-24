import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createAzureDevOps } from "../../src/index.js";

// The real built-in fetch against a local server: only the origin is rewritten.
describe("Azure DevOps poll over real HTTP", () => {
  it("sends encoded paged requests with the token and maps the answers", async () => {
    const token = "integration-token";
    const since = Date.UTC(2026, 11, 1, 12, 30);
    const closedDate = "2026-12-20T10:00:00.1234567Z";
    const me = { id: "me", displayName: "Ada" };
    const pr = (id: number, extra: object = {}) => ({
      pullRequestId: id,
      title: "T",
      creationDate: "2026-12-01T08:00:00Z",
      createdBy: me,
      reviewers: [] as object[],
      ...extra,
    });
    const active = Array.from({ length: 200 }, (_, i) => pr(i + 1));
    const seen: string[] = [];
    const auth = new Set<string | undefined>();
    const server = createServer((req, res) => {
      seen.push(req.url ?? "");
      auth.add(req.headers.authorization);
      const url = new URL(req.url ?? "", "http://x");
      if (url.pathname.endsWith("/connectionData")) {
        res.end(
          JSON.stringify({
            authenticatedUser: { id: me.id, providerDisplayName: "Ada" },
          }),
        );
        return;
      }
      const status = url.searchParams.get("searchCriteria.status");
      const skip = Number(url.searchParams.get("$skip"));
      const value =
        status === "active"
          ? active.slice(skip, skip + 100)
          : status === "completed"
            ? [
                pr(900, {
                  closedDate,
                  reviewers: [{ id: "eve", displayName: "Eve", vote: -5 }],
                }),
              ]
            : [];
      res.end(JSON.stringify({ value }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const provider = createAzureDevOps("org", token, (url, init) =>
        fetch(String(url).replace("https://dev.azure.com", origin), init),
      );
      const result = await provider.poll(
        "My Proj/a&b",
        since,
        new AbortController().signal,
      );

      const list = "/org/My%20Proj/_apis/git/repositories/a%26b/pullrequests?";
      const min =
        "&searchCriteria.minTime=2026-12-01T12%3A30%3A00.000Z&searchCriteria.queryTimeRangeType=closed";
      const page = (status: string, skip: number, extra = "") =>
        `${list}searchCriteria.status=${status}${extra}&%24top=100&%24skip=${skip}&api-version=7.1`;
      expect(seen).toEqual([
        "/org/_apis/connectionData",
        page("active", 0),
        page("active", 100),
        page("active", 200),
        page("completed", 0, min),
        page("abandoned", 0, min),
      ]);
      expect([...auth]).toEqual([
        `Basic ${Buffer.from(`:${token}`).toString("base64")}`,
      ]);
      if (!result.ok) throw new Error(result.message);
      expect(result.events).toHaveLength(203);
      expect(result.events.slice(-2)).toMatchObject([
        {
          kind: "pr.vote",
          time: Date.parse(closedDate),
          repo: "org/My Proj/a&b",
          payload: {
            vote: "rejected",
            forMe: true,
            author: "Eve",
            url: "https://dev.azure.com/org/My%20Proj/_git/a%26b/pullrequest/900",
          },
        },
        {
          kind: "pr.closed",
          payload: { outcome: "completed", forMe: false },
        },
      ]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
