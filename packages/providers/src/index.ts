import type { HolkEvent, Kind, Provider, ProviderFailure } from "@holk/shared";

const refused = (message: string): ProviderFailure => ({
  ok: false,
  reason: "refused",
  message,
});
const failed = (message: string): ProviderFailure => ({
  ok: false,
  reason: "failed",
  message,
});

// Retry-After is a number of seconds or an HTTP date.
function retryTime(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  const time = Number.isNaN(seconds)
    ? Date.parse(header)
    : Date.now() + seconds * 1000;
  return Number.isFinite(time) ? time : undefined;
}

// A page of 100 pull requests with their reviewers can pass 1 MiB.
const MAX_BODY_BYTES = 8 * 1024 * 1024;

// Like response.json(), but stops reading at the cap.
async function readJson(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Throwing inside the loop also cancels the stream.
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new Error("Response body too large");
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    if (ms <= 0) return resolve();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    // setTimeout fires at once above 2^31-1 ms.
    const timer = setTimeout(
      () => {
        signal.removeEventListener("abort", abort);
        resolve();
      },
      Math.min(ms, 2 ** 31 - 1),
    );
    signal.addEventListener("abort", abort, { once: true });
  });
}

const PAGE = 100;
const MAX_PAGES = 100;

type PullRequestStatus = "active" | "completed" | "abandoned";

type Identity = { id: string; displayName: string };
type PullRequest = {
  pullRequestId: number;
  title: string;
  creationDate: string;
  closedDate?: string;
  createdBy: Identity;
  reviewers: (Identity & { vote: number })[];
};

type Comment = {
  id: number;
  author: Identity;
  content: string;
  publishedDate: string;
  commentType?: string;
  isDeleted?: boolean;
};
type Thread = {
  id: number;
  publishedDate: string;
  comments: Comment[];
  properties?: {
    CodeReviewThreadType?: { $value?: unknown };
    CodeReviewRefUpdatedByDisplayName?: { $value?: unknown };
  };
};

// ADR 0002: 0 gives no event.
const VOTES = new Map([
  [10, "approved"],
  [5, "approved"],
  [0, undefined],
  [-5, "rejected"],
  [-10, "rejected"],
] as const);

const isDate = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

const isIdentity = (value: unknown) => {
  const identity = value as Partial<Identity> | null | undefined;
  return (
    typeof identity?.id === "string" && typeof identity.displayName === "string"
  );
};

function isPullRequest(value: unknown, closed: boolean): value is PullRequest {
  const pr = value as Partial<PullRequest> | null;
  return (
    Number.isInteger(pr?.pullRequestId) &&
    typeof pr?.title === "string" &&
    isDate(pr.creationDate) &&
    (!closed || isDate(pr.closedDate)) &&
    isIdentity(pr.createdBy) &&
    Array.isArray(pr.reviewers) &&
    pr.reviewers.every((r) => isIdentity(r) && VOTES.has(r.vote as 0))
  );
}

// A push. The docs do not describe this system thread.
const isRefUpdate = (thread: Partial<Thread>) =>
  thread.properties?.CodeReviewThreadType?.$value === "RefUpdate";

const isText = (comment: Partial<Comment>) =>
  comment.commentType === "text" && !comment.isDeleted;

// Checks only the fields that give events.
function isThread(value: unknown): value is Thread {
  const thread = value as Partial<Thread> | null;
  if (!Number.isInteger(thread?.id) || !Array.isArray(thread?.comments)) {
    return false;
  }
  const comments: (Partial<Comment> | null)[] = thread.comments;
  if (isRefUpdate(thread)) {
    return (
      isDate(thread.publishedDate) &&
      (comments.length === 0 || isIdentity(comments[0]?.author))
    );
  }
  return comments.every(
    (c) =>
      typeof c === "object" &&
      c !== null &&
      (!isText(c) ||
        (Number.isInteger(c.id) &&
          isIdentity(c.author) &&
          typeof c.content === "string" &&
          isDate(c.publishedDate))),
  );
}

// Appends the events of one pull request.
function addEvents(
  events: HolkEvent[],
  {
    status,
    pr,
    threads,
  }: { status: PullRequestStatus; pr: PullRequest; threads: Thread[] },
  context: {
    organization: string;
    repo: string;
    url: string;
    me: string;
    now: number;
  },
): void {
  const { organization, repo, url, me, now } = context;
  // Mention IDs can differ in letter case.
  const mention = `@<${me}>`.toLowerCase();
  const itemId = String(pr.pullRequestId);
  const row = (time: number, kind: Kind, marker: string) => ({
    time,
    itemId,
    repo,
    path: null,
    branch: null,
    dedupKey: JSON.stringify([
      "azure-devops",
      organization,
      repo,
      itemId,
      kind,
      marker,
    ]),
  });
  const base = (author: string, forMe: boolean) => ({
    url: `${url}${itemId}`,
    author,
    title: pr.title,
    forMe,
  });
  const creator = pr.createdBy.displayName;
  const closedAt =
    status === "active" ? undefined : Date.parse(pr.closedDate as string);

  // An event after `now` could move `since` past a close this poll missed,
  // so it waits for the next poll. A PR closed after `now` waits as a whole.
  if (closedAt !== undefined && closedAt > now) return;

  const created = Date.parse(pr.creationDate);
  if (created <= now) {
    events.push({
      ...row(created, "pr.updated", "opened"),
      kind: "pr.updated",
      payload: { ...base(creator, false), change: "opened" },
    });
  }
  for (const reviewer of pr.reviewers) {
    const vote = VOTES.get(reviewer.vote as 0);
    if (vote === undefined) {
      if (status !== "active") continue;
      events.push({
        ...row(now, "pr.review_requested", reviewer.id),
        kind: "pr.review_requested",
        payload: base(creator, reviewer.id === me && pr.createdBy.id !== me),
      });
    } else {
      const mine = pr.createdBy.id === me && reviewer.id !== me;
      events.push({
        ...row(closedAt ?? now, "pr.vote", `${reviewer.id}:${reviewer.vote}`),
        kind: "pr.vote",
        payload: { ...base(reviewer.displayName, mine), vote },
      });
    }
  }
  if (status !== "active") {
    events.push({
      ...row(closedAt as number, "pr.closed", `${status}:${pr.closedDate}`),
      kind: "pr.closed",
      payload: { ...base(creator, false), outcome: status },
    });
  }
  for (const thread of threads) {
    if (isRefUpdate(thread)) {
      // The comment's author can be a service account, not the person.
      const named =
        thread.properties?.CodeReviewRefUpdatedByDisplayName?.$value;
      const pusher =
        typeof named === "string"
          ? named
          : thread.comments[0]?.author.displayName;
      const time = Date.parse(thread.publishedDate);
      if (pusher === undefined || time > now) continue;
      events.push({
        ...row(time, "pr.updated", String(thread.id)),
        kind: "pr.updated",
        payload: { ...base(pusher, false), change: "updated" },
      });
      continue;
    }
    // Comment IDs count up in a thread. My deleted comments count too, so a
    // deletion does not turn a reply into a new key. They are not validated.
    const myFirst = Math.min(
      ...thread.comments
        .filter(
          (c) =>
            c.commentType === "text" &&
            c.author?.id === me &&
            Number.isInteger(c.id),
        )
        .map((c) => c.id),
    );
    for (const comment of thread.comments.filter(isText)) {
      const time = Date.parse(comment.publishedDate);
      if (time > now) continue;
      const kind = comment.content.toLowerCase().includes(mention)
        ? "pr.mention"
        : comment.id > myFirst
          ? "pr.reply"
          : "pr.comment";
      const forMe =
        comment.author.id !== me &&
        (kind !== "pr.comment" || pr.createdBy.id === me);
      events.push({
        ...row(time, kind, `${thread.id}:${comment.id}`),
        kind,
        payload: {
          ...base(comment.author.displayName, forMe),
          // By code point, so an emoji is not cut in half.
          excerpt: [...comment.content.slice(0, 400)].slice(0, 200).join(""),
        },
      });
    }
  }
}

export function createAzureDevOps(
  organization: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): Provider {
  const authorization = `Basic ${Buffer.from(`:${token}`).toString("base64")}`;
  let retryAt = 0;

  async function get(
    path: string,
    signal: AbortSignal,
  ): Promise<{ ok: true; body: unknown } | ProviderFailure> {
    const timeout = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    try {
      await sleep(retryAt - Date.now(), signal);
      timer = setTimeout(() => timeout.abort(), 60_000);
      const response = await fetchFn(
        `https://dev.azure.com/${organization}/${path}`,
        {
          headers: { authorization },
          redirect: "manual",
          signal: AbortSignal.any([signal, timeout.signal]),
        },
      );
      retryAt = Math.max(
        retryAt,
        retryTime(response.headers.get("retry-after")) ?? 0,
      );
      const { status } = response;
      if (status !== 200) {
        await response.body?.cancel();
        const isRefused =
          status === 401 || status === 203 || (status >= 300 && status < 400);
        return isRefused
          ? refused(`Azure DevOps refused the token (HTTP ${status})`)
          : failed(`Azure DevOps answered HTTP ${status}`);
      }
      return { ok: true, body: await readJson(response) };
    } catch {
      // The error text is dropped on purpose: it could quote the request headers.
      return failed("Azure DevOps request failed");
    } finally {
      clearTimeout(timer);
    }
  }

  // The token's user ID.
  async function connect(
    signal: AbortSignal,
  ): Promise<{ ok: true; me: string } | ProviderFailure> {
    if (!/^[a-z0-9-]+$/i.test(organization)) {
      return failed(
        "The organization name may only hold letters, digits and hyphens",
      );
    }
    const result = await get("_apis/connectionData", signal);
    if (!result.ok) return result;
    const user = (
      result.body as {
        authenticatedUser?: { id?: unknown; providerDisplayName?: unknown };
      } | null
    )?.authenticatedUser;
    if (typeof user?.id !== "string") {
      return failed("Azure DevOps sent no user");
    }
    if (user.providerDisplayName === "Anonymous") {
      return refused("Azure DevOps did not accept the token");
    }
    return { ok: true, me: user.id };
  }

  return {
    async check(signal) {
      const user = await connect(signal);
      return user.ok ? { ok: true } : user;
    },

    async poll(repo, since, signal) {
      const names = repo.split("/");
      // "." and ".." would change the path of the request URL.
      if (names.length !== 2 || names.some((n) => /^\.{0,2}$/.test(n))) {
        return failed("The repo must be <project>/<repository>");
      }
      const [project = "", repository = ""] = names.map(encodeURIComponent);
      // Taken first: a later time could move `since` past a close this poll missed.
      const now = Date.now();
      const user = await connect(signal);
      if (!user.ok) return user;

      const repoUrl = `${project}/_apis/git/repositories/${repository}`;
      const prs: { status: PullRequestStatus; pr: PullRequest }[] = [];
      for (const status of ["active", "completed", "abandoned"] as const) {
        const items: unknown[] = [];
        for (let pages = 0; ; pages++) {
          if (pages === MAX_PAGES) {
            return failed("Azure DevOps sent too many pull request pages");
          }
          const query = new URLSearchParams({
            "searchCriteria.status": status,
            ...(status !== "active" && {
              "searchCriteria.minTime": new Date(since).toISOString(),
              "searchCriteria.queryTimeRangeType": "closed",
            }),
            $top: String(PAGE),
            $skip: String(items.length),
            "api-version": "7.1",
          });
          const result = await get(`${repoUrl}/pullrequests?${query}`, signal);
          if (!result.ok) return result;
          const page = (result.body as { value?: unknown } | null)?.value;
          if (!Array.isArray(page) || page.length > PAGE) {
            return failed("Azure DevOps sent no pull request list");
          }
          items.push(...page);
          if (page.length < PAGE) break;
        }
        for (const pr of items) {
          if (!isPullRequest(pr, status !== "active")) {
            return failed("Azure DevOps sent an unexpected pull request");
          }
          prs.push({ status, pr });
        }
      }

      const context = {
        organization,
        repo: `${organization}/${repo}`,
        url: `https://dev.azure.com/${organization}/${project}/_git/${repository}/pullrequest/`,
        me: user.me,
        now,
      };
      // Mapped as they arrive, so no raw thread list outlives its request.
      const events: HolkEvent[] = [];
      for (const { status, pr } of prs) {
        const result = await get(
          `${repoUrl}/pullrequests/${pr.pullRequestId}/threads?api-version=7.1`,
          signal,
        );
        if (!result.ok) return result;
        const threads = (result.body as { value?: unknown } | null)?.value;
        if (!Array.isArray(threads) || !threads.every(isThread)) {
          return failed("Azure DevOps sent an unexpected thread list");
        }
        addEvents(events, { status, pr, threads }, context);
      }

      return { ok: true, events };
    },
  };
}
