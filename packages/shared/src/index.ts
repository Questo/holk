export const KINDS = [
  "session.started",
  "session.stopped",
  "session.prompt",
  "session.idle",
  "session.waiting",
  "session.message",
  "pr.updated",
  "pr.review_requested",
  "pr.comment",
  "pr.reply",
  "pr.mention",
  "pr.vote",
  "pr.closed",
] as const;

export type Kind = (typeof KINDS)[number];

export type HookKind = Extract<
  Kind,
  `session.${"started" | "stopped" | "prompt" | "idle" | "waiting"}`
>;

export type HookPost = { kind: HookKind; sessionId: string; cwd: string };

export type ProviderBase = {
  url: string;
  author: string;
  title: string;
  forMe: boolean;
};

type Excerpt = ProviderBase & { excerpt: string };

export type Payloads = {
  "session.started": Record<string, never>;
  "session.stopped": Record<string, never>;
  "session.prompt": Record<string, never>;
  "session.idle": Record<string, never>;
  "session.waiting": Record<string, never>;
  "session.message": {
    model: string;
    input: number;
    output: number;
    cacheWrite: number;
    cacheRead: number;
  };
  "pr.updated": ProviderBase & { change: "opened" | "updated" };
  "pr.review_requested": ProviderBase;
  "pr.comment": Excerpt;
  "pr.reply": Excerpt;
  "pr.mention": Excerpt;
  "pr.vote": ProviderBase & { vote: "approved" | "rejected" };
  "pr.closed": ProviderBase & { outcome: "completed" | "abandoned" };
};

type EventRow = {
  time: number;
  itemId: string;
  path: string | null;
  repo: string | null;
  branch: string | null;
  dedupKey: string | null;
};

export type HolkEvent = {
  [K in Kind]: EventRow & { kind: K; payload: Payloads[K] };
}[Kind];

export type ProviderFailure = {
  ok: false;
  reason: "refused" | "failed";
  message: string;
};
// The `repo` of a provider event is `<organization>/<project>/<repository>`.
export type Provider = {
  check(signal: AbortSignal): Promise<{ ok: true } | ProviderFailure>;
  poll(
    repo: string, // the config value, "<project>/<repository>"
    since: number, // UTC ms: also return PRs that closed after this
    signal: AbortSignal,
  ): Promise<{ ok: true; events: HolkEvent[] } | ProviderFailure>;
};
export type CreateProvider = (organization: string, token: string) => Provider;
