# 0003. Node type definitions: `@types/node`

Status: accepted

## Context

Step 1 ([SPEC 13](../SPEC.md#13-build-order)) needs `node:sqlite` (ADR 0001),
`node:http`, `node:fs` and `process` in `daemon`, `os` and `apps/holk`
([SPEC 5](../SPEC.md#5-architecture)). The repo has no Node type definitions.

Facts (checked 2026-12-14):

- `tsc -p packages/daemon --noEmit --composite false` fails with TS2591 on
  `node:sqlite`, `node:http` and `process`. Root devDependencies are `@biomejs/biome`,
  `typescript` ^7.0.2 and `vitest` ^5.1.2. Engines: `node >=24.15.0`. Local Node 24.15.0.
- TypeScript 7.0.2 does not load `@types/*` packages when `types` is not set. Tested in
  a scratch project with `@types/node` present: no `types` field and `types: []` both
  give TS2591. `types: ["node"]` compiles. So installing alone fixes nothing.
- A test file that imports `vitest`, with no `types` field, still gets TS2591 on
  `process`. Tested. Vitest does not leak Node globals into `shared` or `web`.
- `tsconfig.base.json` has no `lib`. The default lib for `ES2023` includes DOM. Tested:
  `document` and `fetch` resolve in every package except `web`, which sets `lib`.
- `@types/node` latest is 26.6.12. The newest 24.x is 24.19.5 (2026-12-10). It depends
  on `undici-types` `>=7.24.0 <7.24.7`. Unpacked 2.6 MB, plus 0.2 MB. Checked with `npm view`.
- `@types/node` minors do not follow Node minors. Published 24.x minors: 0 to 13, then
  19. Node 24 is at 24.24.0 (2026-12-07,
  [index.json](https://nodejs.org/dist/index.json)). No types release matches the
  24.15 floor.
- 24.19.5 declares `module "node:sqlite"` with `DatabaseSync`, the `timeout` and
  `enableForeignKeyConstraints` options, `isTransaction`, `iterate` and `backup`. A
  scratch file that uses these, `node:http`, `node:fs` and `process` compiles with
  `tsc` 7.0.2. Hook-style code (`process.stdin`, `fetch`, `AbortSignal.timeout`) compiles.
- Optional peer `@types/node`: `vitest` 5.1.2 wants `^22.0.0 || >=24.0.0`, `vite` 8.4.2
  wants `^20.19.0 || >=22.12.0`. 24.19.5 fits both.
- Biome 2.6.11 output on scratch sources is the same with and without `@types/node`. Tested.

Options:

| Option                                                           | Cost                                                                                          |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| A. Root devDependency, `types: ["node"]` per Node package        | Five one-line tsconfig edits. A new Node package must opt in, or it fails to compile.         |
| B. devDependency in each Node package, `types` as in A           | Five version ranges to keep in sync. The guard is still `types`, not the dependency.          |
| C. Root devDependency, `types: ["node"]` in `tsconfig.base.json` | One edit. `shared` and `web` must opt out with `types: []`. A new package gets Node silently. |

Version range: `^24.19.5` stays on major 24, the engine major. `^26` (latest) declares
Node 26 APIs that fail on 24.15. An exact pin gains nothing over the lockfile.

## Decision

Use option A. Add `@types/node` `^24.19.5` to the root `devDependencies`, next to
`typescript` and `vitest`.

Add `"types": ["node"]` to `compilerOptions` in the tsconfig of `daemon`, `os`,
`providers`, `hook` and `apps/holk`. These run in Node. `hook` reads stdin and posts
over HTTP, so it needs `process`. Types emit no code, so the hook start time does not
change.

`shared` and `web` get no `types` field. The TypeScript 7 default `[]` keeps Node
globals out. Do not set `types` in `tsconfig.base.json`.

No change to `vitest.config.mts` or `biome.json`.

## Consequences

- Easier: step 1 compiles. Node globals are opt-in per package, so `shared` and `web`
  fail to compile if they use `process` or `node:*`.
- Harder: a new Node package needs the `types` line. The error (TS2591) names the fix.
- Risk: the types follow the newest Node 24.x, not the 24.15 floor. An API added after
  24.15 compiles but fails at runtime on 24.15. Which APIs this covers is unverified.
  Run tests on Node 24.15 to catch it.
- Risk: the DOM default lib stays in every package except `web`. A Node package can
  use a DOM-only global without a compile error. A separate ADR can set `lib`.
- Risk: pnpm may now resolve the optional peer for `vitest` and `vite`, and rewrite
  their lockfile entries (unverified).
- Not tested in the repo itself: the five tsconfig edits and `pnpm build`. Tested only
  in a scratch project with `tsc` 7.0.2.
