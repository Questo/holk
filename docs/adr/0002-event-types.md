# 0002. Event types in `@holk/shared`

Status: accepted

## Context

`packages/shared` exports the event types that `hook`, `daemon` and `providers` share
([SPEC 5](../SPEC.md#5-architecture)). The kinds, the `events` row and the dedup rules
are in [SPEC 6](../SPEC.md#6-data-model). The hook posts to `/api/hook`
([SPEC 7](../SPEC.md#7-ai-usage-tracking)). Config types stay in `daemon`
([SPEC 10](../SPEC.md#10-configuration)).

Facts (checked 2026-12-14):

- `hook` imports only `shared` and must start fast. Tested with `tsc` 7.0.2: an
  `import type` from `shared` emits no `import` in the hook output.
- Claude Code hook input has `session_id`, `cwd`, `transcript_path` and
  `hook_event_name`. It has no git branch and no timestamp. `Stop` means "turn
  finished", not "session ended". `SessionEnd` means "session ended". `Notification`
  has `notification_type`, for example `permission_prompt` and `idle_prompt`
  ([hooks docs](https://code.claude.com/docs/en/hooks)).
- Claude Code also has `http` hooks, but `SessionStart` does not support them (same
  docs). So `packages/hook` stays.
- Tested with `node:sqlite` on Node 24.15.0: a `UNIQUE` column accepts many `NULL`
  values but only one `''`. `INSERT OR IGNORE` drops the second `''`.
- One Claude message ID can repeat in a log with identical usage
  ([SPEC 14](../SPEC.md#14-facts)).
- `zod` 4.6.7 is 6.1 MB unpacked. `valibot` 1.6.0 is 1.9 MB. Checked with `npm view`.

Options:

| Option                                             | Cost                                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A. Plain TS types, one payload type per kind       | Daemon writes its own body checks at `/api/hook`. No dependency.                                 |
| B. Schema library (`zod` or `valibot`)             | New dependency. Runtime import in the hook slows start. SPEC 10 already avoids schema libraries. |
| C. Loose type `{ kind: string; payload: unknown }` | Less code now. Every reader casts. No compile-time check that a payload fits its kind.           |

## Decision

Use option A. `shared` holds types and one `const` array of kinds. No imports, no
dependency.

Kinds, one per SPEC 6 item:

| Kind                  | Source                               | Payload                                                  |
| --------------------- | ------------------------------------ | -------------------------------------------------------- |
| `session.started`     | hook `SessionStart`                  | `{}`                                                     |
| `session.stopped`     | hook `SessionEnd`                    | `{}`                                                     |
| `session.prompt`      | hook `UserPromptSubmit`              | `{}`                                                     |
| `session.idle`        | hook `Stop`                          | `{}`                                                     |
| `session.waiting`     | hook `Notification` (see Resolved 2) | `{}`                                                     |
| `session.message`     | log reader                           | `{ model, input, output, cacheWrite, cacheRead }`        |
| `pr.updated`          | provider                             | `ProviderBase & { change: 'opened' \| 'updated' }`       |
| `pr.review_requested` | provider                             | `ProviderBase`                                           |
| `pr.comment`          | provider                             | `ProviderBase & { excerpt }`                             |
| `pr.reply`            | provider                             | `ProviderBase & { excerpt }`                             |
| `pr.mention`          | provider                             | `ProviderBase & { excerpt }`                             |
| `pr.vote`             | provider                             | `ProviderBase & { vote: 'approved' \| 'rejected' }`      |
| `pr.closed`           | provider                             | `ProviderBase & { outcome: 'completed' \| 'abandoned' }` |

- `ProviderBase` is `{ url, author, title, forMe }`. The provider knows the token's user,
  so it sets `forMe`. The daemon notification rules read it.
- Token field names match the `prices` keys in SPEC 10.
- One comment gives one event. The provider takes the first match: mention, reply,
  comment.
- Session state follows the latest event: started or idle is idle, prompt is running,
  waiting is waiting, stopped is ended.
- Azure DevOps votes: 10 and 5 map to `approved`. -5 and -10 map to `rejected`. 0
  gives no event.

Row type `HolkEvent`: a union over kinds, so `payload` narrows on `kind`.
Fields: `time` (UTC ms), `kind`, `itemId`, `path`, `repo`, `branch`, `payload`,
`dedupKey`. Unused fields are `null`, not `''`.

- Sessions: `itemId` is the session ID, `path` is `cwd`, `repo` is `null`.
- Provider: `itemId` is the PR ID, `repo` is the config path `repo` value, `path` is `null`.
- Hook events: `branch` is `null`. The daemon sets `time` on receipt.

Dedup key (`string | null`):

- `session.message`: the Claude message ID.
- Provider: `JSON.stringify([provider, organization, repo, itemId, kind, marker])`. The kind
  is in the key, so two kinds on one PR never collide. The provider picks the marker,
  for example a comment ID or an update timestamp.
- Hook: `null`.

Hook body: `HookPost = { kind: HookKind; sessionId: string; cwd: string }`, where
`HookKind` is the five hook kinds (`session.started`, `session.stopped`,
`session.prompt`, `session.idle`, `session.waiting`). The hook maps the Claude event
name and drops all other fields. Prompt and message text do not leave the hook.

`session.waiting` comes from `Notification` with `notification_type` of
`permission_prompt` or `elicitation_dialog`. In both, Claude waits for the user. The
hook drops all other types. `idle_prompt` is not waiting, because `session.idle`
already covers it.

## Consequences

- Easier: one compile-time contract for three packages. The hook imports types only.
- Harder: the daemon validates `/api/hook` bodies by hand. A new kind touches
  `shared`, the store readers and the notification rules.
- Risk: the Claude hook format is not stable. A renamed event or field breaks the
  hook mapping silently. The log reader still counts tokens.
- Risk: a forked or resumed session may copy messages into a new log file. The
  message ID key keeps the first copy only, so the tokens stay on the first session
  (unverified).
- Risk: `forMe` is fixed at poll time. A later change in user identity does not fix
  old rows. This differs from the read-time rule idea in SPEC 6.
- Risk: after the user answers a permission prompt, the state stays "waiting" until
  the turn ends. A `PostToolUse` hook would fix it but adds many events. Accepted for
  version 1.
- Risk: the Azure DevOps vote values come from memory, and "waiting for author" shows
  as `rejected`. The provider issue must verify the values against the Azure DevOps
  docs.
- Risk: the meaning of the `agent_needs_input` notification type is unverified. The
  hook drops it.
