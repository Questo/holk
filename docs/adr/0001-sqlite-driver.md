# 0001. SQLite driver: `node:sqlite`

Status: accepted

## Context

The store in `packages/daemon` needs a SQLite driver ([SPEC 5](../SPEC.md#5-architecture),
[SPEC 6](../SPEC.md#6-data-model)). Users install one npm package
([SPEC 12](../SPEC.md#12-install)), and native modules may not bundle cleanly
([SPEC 14](../SPEC.md#14-facts)). Load is small: one user, one writer, append-only events.

Facts (checked 2026-12-14):

- `node:sqlite` is Stability 1.2 "Release candidate" since v24.15.0 and v25.7.0. It has
  no flag since v22.13.0 ([Node 24 docs](https://nodejs.org/docs/latest-v24.x/api/sqlite.html)).
- [nodejs/node#61262](https://github.com/nodejs/node/pull/61262) marks it release
  candidate and removes the `ExperimentalWarning`. Tested on Node 24.15.0: no warning.
- On local Node 24.11.1, `node:sqlite` still prints `ExperimentalWarning`. It bundles
  SQLite 3.50.4. Tested. Node 24.15.0 bundles SQLite 3.51.3. Tested.
- Tested on 24.11.1: WAL via `PRAGMA`, `json_extract`, prepared statements, `iterate`,
  `backup`, user functions. Constructor options include `timeout` (v24.0) and
  `enableForeignKeyConstraints` (default on). There is no `transaction()` or `pragma()`
  helper. Use `exec('BEGIN')` / `COMMIT` / `ROLLBACK` and `isTransaction`.
- Rows have a null prototype. Under Vitest 5.1.2, `toEqual` passes and `toStrictEqual`
  against a plain object fails. Tested, also on 24.15.0. `node:sqlite` loads in Vitest
  with no config.
- `better-sqlite3` 13.2.0 (2026-11-14): `engines` `>=22`, one dependency
  (`node-addon-api`), no install script. The tarball ships prebuilt binaries for
  linux, linuxmusl, darwin and win32, each x64 and arm64. Unpacked size 27.8 MB.
  Other platforms fail at `require`, with no compile fallback. Checked with `npm view`
  and the tarball.
- `better-sqlite3` has `transaction()`, `pragma()`, `backup()`, and bundles SQLite 3.54.1.
- Speed, tested on Node 24.15.0, in memory, 200k inserts in one transaction, then a
  GROUP BY: `node:sqlite` 66 ms and 38 ms. `better-sqlite3` 118 ms and 34 ms. Both are
  far faster than this workload needs.
- `better-sqlite3` 13.2.0 loads and passes a basic test under Vitest 5.1.2 on Linux.
  Tested.
- Not tested: macOS and Windows, for both drivers (unverified).
- Node 24 is in maintenance LTS until 2028-04-30
  ([schedule](https://github.com/nodejs/Release/blob/main/schedule.json)).

|                | `node:sqlite`                                               | `better-sqlite3` 13                                                                      |
| -------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Install        | Nothing. Built into Node.                                   | +27.8 MB, 8 platform binaries. Not bundleable, must stay a runtime dependency of `holk`. |
| API fit        | Sync, enough. Write a small transaction helper.             | Sync, richer helpers.                                                                    |
| Stability      | Release candidate. API may still change before Stability 2. | Stable, mature.                                                                          |
| Node floor     | `>=24.15.0` to avoid the warning.                           | `>=22`.                                                                                  |
| SQLite version | Tied to the Node release (3.50.4 on 24.11.1).               | Upgrades with the package.                                                               |
| Maintenance    | Node core team.                                             | One upstream project, active.                                                            |
| Vitest         | Works. Mind null-prototype rows.                            | Works on Linux (tested). Normal native-module use.                                       |

## Decision

Use `node:sqlite` (`DatabaseSync`) for the store. Raise the Node floor to `>=24.15.0`.
Only the store module in `packages/daemon` imports `node:sqlite`. Keep a thin store
API there, so a later switch to `better-sqlite3` touches one module.

## Consequences

- Easier: no new dependency, no native binary, no bundling issue for SQLite. One open
  item in SPEC 14 closes.
- Harder: we write our own transaction helper. Tests use `toEqual`, not `toStrictEqual`,
  on rows.
- Risk: the API is a release candidate. A breaking change in a later Node release
  can force code changes.
- Risk: users on Node 24.0 to 24.14 see `ExperimentalWarning`, or fail the engines check.
- Risk: the SQLite version follows Node. A SQLite fix arrives only with a Node update.
- Fallback: `better-sqlite3` 13 if a needed feature is missing. That needs a new ADR
  and user approval for the dependency.
