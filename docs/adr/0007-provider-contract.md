# 0007. Provider contract: one poll that returns events, built-in fetch

Status: accepted

## Context

Build step 4 ([SPEC 13](../SPEC.md#13-build-order)) needs the provider interface
([SPEC 8](../SPEC.md#8-provider-tracking)). `shared` already has the `pr.*` kinds and
payloads ([ADR 0002](0002-event-types.md)). They do not change. Token storage is
[ADR 0006](0006-keyring.md).

Facts (checked 2026-12-24). "Docs" is Microsoft Learn, REST 7.1. No test used a real token.

- [PR list](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/get-pull-requests?view=azure-devops-rest-7.1):
  filters on status, and on created or closed time. It has no "last updated" field. Each PR
  has `reviewers[]` with `id`, `vote` and `isContainer` (a team), without times. Votes are
  10, 5, 0, -5 and -10, as ADR 0002 assumed.
- [Threads](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-request-threads/list?view=azure-devops-rest-7.1):
  one request per PR, no "since" filter. The docs sample repeats comment ID 1 in every
  thread. It also shows system threads for pushes (`CodeReviewThreadType: RefUpdate`), but
  the docs do not describe them.
- Both need the token scope Code (read), `vso.code`. A personal access token (PAT) goes in
  a [Basic header](https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate?view=azure-devops).
- A mention in Markdown is
  [`@<userID>`](https://learn.microsoft.com/en-us/azure/devops/organizations/notifications/at-mentions?view=azure-devops).
  The exact text in a PR comment is unverified.
- `_apis/connectionData` returns the token's user. It has no REST reference page. That it
  works with a Code (read) PAT is unverified.
- Tested with a false token: a private organization answers 302 to a sign-in page. One with
  public projects answers **200 as the user "Anonymous"**.
- [Rate limits](https://learn.microsoft.com/en-us/azure/devops/integrate/concepts/rate-limits?view=azure-devops):
  200 units per user in 5 minutes. Azure first delays requests, up to 30 seconds each, then
  sends 429. `Retry-After` can also come with a 200.
- Node 24 has `fetch`. It uses proxy variables only with `--use-env-proxy` (`node --help`).

| Interface                            | Cost                                                                                                                             |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| A. Three list methods, as in SPEC 8  | Raw types for PRs, comments and reviews in `shared`. The daemon must know the user, votes and mentions. Fetches the PR list twice. |
| B. One `poll` that returns events    | The provider does all mapping. A second provider would repeat the kind rules.                                                    |

| HTTP client                       | Cost                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------- |
| A. Built-in `fetch`               | We write auth, paging and response checks for three GET endpoints.               |
| B. `azure-devops-node-api` 17.0.2 | New dependency, MIT, 5.0 MB unpacked, two direct dependencies, for three GETs.   |

## Decision

Use interface B and HTTP client A. `shared` gets these types and no runtime code:

```ts
export type ProviderFailure = { ok: false; reason: "refused" | "failed"; message: string };
export type Provider = {
  check(signal: AbortSignal): Promise<{ ok: true } | ProviderFailure>;
  poll(
    repo: string, // the config value, "<project>/<repository>"
    since: number, // UTC ms: also return PRs that closed after this
    signal: AbortSignal,
  ): Promise<{ ok: true; events: HolkEvent[] } | ProviderFailure>;
};
export type CreateProvider = (organization: string, token: string) => Provider;
```

`apps/holk` passes the `CreateProvider` function to the daemon, as it does for the tray.
Both methods resolve with a failure and do not reject. `message` never holds the token.

**Daemon**

- One instance per connection. A new token gives a new instance.
- The `repo` of a provider event is `<organization>/<project>/<repository>`, so equal names
  in two organizations stay apart. The provider adds the organization. `poll` and the config
  take `<project>/<repository>`. This replaces that rule of ADR 0002.
- One poll per connection and `repo` pair, at the shortest `pollSeconds` of its projects.
  Polls of one connection never overlap. A stop aborts the running poll.
- It stores all events of a poll in one transaction, or none. The dedup key drops repeats.
- `since` is the newest `pr.*` event time for that `organization` and `repo`, or now if there is none, minus 10
  minutes for clock differences. So no new table is needed.
- Success sets `tokenState` to `ok`, `refused` sets `refused`, `failed` leaves it.
- After a failure the wait doubles, up to 30 minutes. A success resets it.

**Azure DevOps provider**

- One poll: `connectionData`, active PRs, PRs completed and PRs abandoned since `since`, then
  the threads of each PR. That is 4 + N requests, plus extra pages, one at a time.
- 401, 203, a redirect or the "Anonymous" user is `refused` (401 and 203 are unverified).
  All other errors are `failed`. It does not follow redirects. A request times out after 60 s.
- After a `Retry-After`, the instance waits that long before its next request.

| Kind                  | Source                                                 | Marker                | `forMe`              |
| --------------------- | ------------------------------------------------------ | --------------------- | -------------------- |
| `pr.updated` opened   | `creationDate`                                         | `opened`              | no                   |
| `pr.updated` updated  | `RefUpdate` thread                                     | thread ID             | no                   |
| `pr.review_requested` | active PR, reviewer with vote 0                        | reviewer ID           | the reviewer is me   |
| `pr.mention`          | comment that mentions me                               | thread and comment ID | yes                  |
| `pr.reply`            | comment after one of mine in the same thread           | thread and comment ID | yes                  |
| `pr.comment`          | all other comments                                     | thread and comment ID | the PR is mine       |
| `pr.vote`             | reviewer with a vote other than 0                      | reviewer ID and vote  | the PR is mine       |
| `pr.closed`           | `closedDate`                                           | outcome and time      | no                   |

- My own actions are never `forMe`. Only `text` comments that are not deleted count.
- Reviews and votes have no time in the API. They get the poll time, or `closedDate` if the
  PR is closed.
- It builds `url` from the config values, not from the response. `excerpt` is the first 200
  characters.

## Consequences

- Easier: the daemon needs no Azure knowledge. No dependency, no migration.
- Harder: we own paging and response checks. Every poll reads all threads of all active PRs.
- Risk: the cost of a thread request in rate limit units is unverified. Many active PRs with
  a short `pollSeconds` can slow the user's own Azure DevOps use.
- Risk: `connectionData` and `RefUpdate` are not a documented contract. If the first breaks,
  polling stops. If the second breaks, only "updated" events stop. Test both, and the
  mention text, with a real organization before the code is final.
- Risk: some facts are lost: a comment on a PR that closed before `since`, an edited
  comment, a second review request to the same person, and a repeat of an earlier vote.
- Risk: some companies block PATs. Those users cannot use the provider.
- Risk: behind a company proxy, `fetch` fails unless the daemon turns on proxy support.

## SPEC changes

- SPEC 8: replace the three "list" items with: check a token; poll one repository and return
  its events (pull requests, comments, review requests, votes). Add: one poll per connection
  and `repo`, at the shortest `pollSeconds` of the projects that share it.
