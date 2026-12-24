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
    // A full page, so paging shows. Each PR also costs one thread request.
    const active = Array.from({ length: 100 }, (_, i) => pr(i + 1));
    const bob = { id: "bob", displayName: "Bob" };
    const at = "2026-12-19T09:00:00Z";
    const comment = (id: number, extra: object = {}) => ({
      id,
      author: bob,
      content: "hi",
      publishedDate: at,
      commentType: "text",
      ...extra,
    });
    // The threads of PR 900. All other PRs have none.
    const threads = [
      {
        id: 5,
        comments: [
          comment(1, { author: me }),
          comment(2, { content: "@<ME> look" }),
          comment(3, { content: "x".repeat(250) }),
          comment(4, { isDeleted: true }),
          comment(5, { commentType: "system" }),
        ],
      },
      { id: 6, comments: [comment(1)] },
      { id: 7, comments: [] },
      {
        id: 8,
        publishedDate: at,
        comments: [comment(1, { commentType: "system" })],
        properties: {
          CodeReviewThreadType: { $type: "System.String", $value: "RefUpdate" },
        },
      },
    ];
    let open = 0;
    let most = 0;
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
      if (url.pathname.endsWith("/threads")) {
        const value = url.pathname.endsWith("/900/threads") ? threads : [];
        res.end(JSON.stringify({ value }));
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
      const provider = createAzureDevOps("org", token, async (url, init) => {
        most = Math.max(most, ++open);
        const response = await fetch(
          String(url).replace("https://dev.azure.com", origin),
          init,
        );
        open--;
        return response;
      });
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
        page("completed", 0, min),
        page("abandoned", 0, min),
        ...[...active.map((p) => p.pullRequestId), 900].map(
          (id) => `${list.replace("?", "")}/${id}/threads?api-version=7.1`,
        ),
      ]);
      expect(most).toBe(1);
      expect([...auth]).toEqual([
        `Basic ${Buffer.from(`:${token}`).toString("base64")}`,
      ]);
      if (!result.ok) throw new Error(result.message);
      // 100 opened, then opened, vote and closed of PR 900, then its threads.
      expect(result.events).toHaveLength(108);
      const fromThreads = result.events.slice(103);
      expect(
        fromThreads.map((e) => [
          e.kind,
          JSON.parse(e.dedupKey ?? "[]")[5],
          "forMe" in e.payload && e.payload.forMe,
        ]),
      ).toEqual([
        ["pr.comment", "5:1", false],
        ["pr.mention", "5:2", true],
        ["pr.reply", "5:3", true],
        ["pr.comment", "6:1", true],
        ["pr.updated", "8", false],
      ]);
      expect(fromThreads[2]?.payload).toMatchObject({
        excerpt: "x".repeat(200),
      });
      expect(fromThreads[4]?.payload).toMatchObject({ change: "updated" });
      expect(new Set(result.events.map((e) => e.dedupKey)).size).toBe(108);
      expect(result.events.slice(101, 103)).toMatchObject([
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
