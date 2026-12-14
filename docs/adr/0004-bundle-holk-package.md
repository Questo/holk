# 0004. Bundle the workspace into `holk` with `rolldown`

Status: accepted

## Context

Users install one npm package, `holk` ([SPEC 12](../SPEC.md#12-install)). The workspace
is a development structure only, and `apps/holk` is the only published package
([SPEC 5](../SPEC.md#5-architecture)). `hook` must start fast and imports only `shared`
([SPEC 5](../SPEC.md#5-architecture), [SPEC 7](../SPEC.md#7-ai-usage-tracking)).
Bundling and native modules (keyring, tray) are not verified
([SPEC 14](../SPEC.md#14-facts)). Issue #18 adds the `bin` entry and excludes bundling.

Facts (checked 2026-12-14, Node 24.15.0, pnpm 12.16.1, on a scratch copy of the repo):

- `apps/holk` depends on six `@holk/*` packages with `workspace:*`. `pnpm pack` rewrites
  them to `0.0.0`. No such packages exist on npm (unverified), so the install fails.
- Today no package has a third-party runtime dependency. No keyring or tray library is
  chosen yet.
- `rolldown` 1.4.0 is already installed: `vite` 8.4.2 (from `vitest`) depends on
  `rolldown` `~1.4.0`. It has a CLI, MIT license, `engines` `^20.19.0 || >=22.12.0`. It
  has no install script. The Linux x64 binding is 23 MB, already on disk.
- `rolldown` 1.4.0 on the `tsc -b` output of `apps/holk` gave one 12.7 kB ESM file. It
  inlined all `@holk/*` code and kept `node:*` imports external. It kept a first-line
  shebang. Tested.
- The packed bundle, installed outside the workspace, ran `start`, `status` and `stop`.
  `status` printed the version from the tarball `package.json`. The runtime read of
  `../package.json` in `index.ts` works when the bundle sits one folder below
  `package.json`. Tested.
- `npm install -g` of the tarball set the execute bit on the `bin` file. Tested.
- Node start time, mean of 20 runs: empty hook bundle 18 ms, CLI bundle 37 ms. Tested.
- `tsc` output plus `bundledDependencies` in `apps/holk`: `pnpm pack` put all `@holk/*`
  packages and their third-party dependencies in the tarball. `npm install -g` of it ran
  `holk status`. It shipped 89 files, with `src`, tests and `tsconfig`. Nested
  `package.json` files kept `workspace:*` and `private: true`. Tested.
- `esbuild` 0.28.2 is not installed. It has a `postinstall` script and 26 optional
  platform packages. `tsdown` 0.23.10 adds 14 dependencies, with `rolldown` `~1.5.0`, a
  second copy. Checked with `npm view`.
- A bundler cannot inline a native `.node` binary. It must stay an external package that
  npm installs for the user's platform (unverified for the future keyring and tray
  libraries).

| Option                                     | New dependency                         | Cost                                                                                                                                                              |
| ------------------------------------------ | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. `rolldown` on `tsc` output              | `rolldown` `~1.4.0`, already installed | One config file. Version tied to `vite`. A pre-built bundle must be regenerated after each build.                                                                 |
| B. `esbuild` on `tsc` output               | `esbuild`, new, install script         | Same as A, plus a new download and an install script to allow in pnpm (unverified).                                                                               |
| C. `tsdown`                                | `tsdown` and 14 dependencies           | Pre-1.0. Second `rolldown` copy. Adds type output we do not need.                                                                                                 |
| D. `tsc` output with `bundledDependencies` | None                                   | Six `files` fields to keep tests and `src` out. Published `@holk/*` names. Third-party binaries come from the packing machine, so only its platform (unverified). |
| E. Publish every workspace package         | None                                   | Seven packages, an npm scope, lockstep versions. Breaks SPEC 5 and 12.                                                                                            |

## Decision

Use option A. Add `rolldown` `~1.4.0` as a devDependency of `apps/holk`, the range that
`vite` already uses.

- Inputs: the `tsc` output of `apps/holk` and of `packages/hook`. Bundle each entry on
  its own, with no shared chunks. Output: `apps/holk/dist/holk.js` and
  `apps/holk/dist/hook.js`. The bundle never overwrites a `tsc` output file.
- `pnpm build` runs `tsc -b`, then the bundler. `bin.holk` points to `dist/holk.js`, in
  the workspace and in the tarball. `files` lists only the two bundle files.
- Inline every `@holk/*` import. Keep every other package external. Each third-party
  runtime dependency, native or not, goes in `dependencies` of `apps/holk`, so npm
  installs it for the user's platform.
- Move the `@holk/*` entries in `apps/holk` to `devDependencies`.
- Version: keep the runtime read of `../package.json`. It works in the bundle. No
  `define` and no build-time injection.
- Hook: `dist/hook.js` holds only hook and `shared` code. `holk install` points the hook
  command at this file, not at the CLI bundle. The exact command form belongs to step 8.

## Consequences

- Easier: one install, two JS files, no `@holk/*` names on npm. No new download.
  Platform binaries install per user, not per packer.
- Harder: `pnpm build` has a second step. The `rolldown` range must follow `vite`, or
  pnpm installs a second copy.
- Risk: a workspace package adds a third-party dependency but `apps/holk` does not list
  it. The bundle then fails at import on a user machine. A packed-tarball test catches
  static imports only.
- Risk: the version read breaks if the bundle moves to another folder depth, or if code
  splitting moves the read into a chunk.
- Risk: a native keyring or tray module may still fail on some platforms. That is a
  per-library choice, outside this ADR.
- Risk: `rolldown` options may change between minor versions. Only 1.4.0 was tested.
- Not covered: static files for `packages/web` (step 6). They need their own copy step.
- Not tested in the repo itself, and not on macOS or Windows.
