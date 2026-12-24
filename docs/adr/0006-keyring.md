# 0006. Keyring: own D-Bus Secret Service client, Linux only in version 1

Status: accepted

## Context

The daemon stores, reads and deletes one token per provider connection
([SPEC 4](../SPEC.md#4-concepts), [SPEC 11](../SPEC.md#11-security)). The API needs a clear
"keyring not available" result: 503 on a write, `unchecked` on a read
([SPEC 5](../SPEC.md#web-api)). macOS and Windows are not tested in version 1, but the code
is written for them ([SPEC 3](../SPEC.md#3-non-goals-version-1)).

Facts (checked 2026-12-24):

- `packages/os` has a D-Bus client (ADR 0005). Tested here, read-only, on GNOME Keyring 50:
  it opened a `plain` session, found the default collection and searched it, in 1 to 2 ms
  per call. Storing, reading back, deleting and a locked keyring are not tested.
- With no Secret Service, a call fails with `ServiceUnknown`. With no bus address, the
  connect fails. Both tested. An open call has no timeout (source).
- The [Secret Service API](https://specifications.freedesktop.org/secret-service/latest-single/)
  finds items by attributes. `CreateItem` can replace an item with the same attributes. A
  locked collection refuses reads and writes. Unlocking can need a prompt.
- `plain` does not encrypt the token on the user's session bus.
- `secret-tool` takes the token on stdin (man page). It is part of `libsecret` on Fedora.
  Other distributions may package it separately (unverified).
- macOS: `security` stores and reads items. With `-i` it reads commands from stdin
  ([man page](https://keith.github.io/xcode-man-pages/security.1.html)), so the token stays
  out of the process list.
- Windows: [`cmdkey`](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/cmdkey)
  does not show stored passwords. PowerShell can use `PasswordVault`, but that
  [roams credentials](https://learn.microsoft.com/en-us/windows/apps/develop/security/credential-locker)
  with the Microsoft account. Local-only storage needs C# that calls `CredWriteW` from
  PowerShell (unverified).
- `keytar`: last release 2022-02-17. It has an install script. Out.
- `@napi-rs/keyring` 2.1.3: MIT, released 2026-12-14, 9.3 million downloads a week, no
  install script listed. On Linux it
  [silently falls back](https://github.com/Brooooooklyn/keyring-node) to a kernel keyring
  that is lost at reboot, unless the code pins `secret-service`.

| Option                                | Installs                                              | Cost                                                                                                                                         |
| ------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| A. `@napi-rs/keyring`, all platforms  | 52 kB plus one native binary per user (0.6 to 2.9 MB) | About 30 lines (estimate). First runtime dependency: native code in the process that holds tokens. Not run here. macOS and Windows untested. |
| B. OS command-line tools              | Nothing, but `secret-tool` may be missing             | One child process per call and three sets of output and exit codes to parse. Windows needs embedded C#.                                      |
| C. Own D-Bus on Linux, none elsewhere | Nothing                                               | About 120 lines on the existing client (estimate). No providers on macOS and Windows.                                                        |

## Decision

Use option C. `packages/os` exports three async functions: get, set and delete a token by
connection `id`. `apps/holk` passes them to the daemon, as it does for the tray.

- **Linux**: each operation opens a D-Bus connection, uses a `plain` session and closes it.
  Items go in the default collection with the attributes `service=holk` and
  `connection=<id>`. Set replaces the item. Get returns `undefined` if there is no item.
  Delete of a missing item succeeds.
- **macOS and Windows**: every operation fails as "not available". We do not ship
  secret-handling code that nobody has run. A later ADR can add option A there.
- **Not available** is one error type. It covers: no bus, no service, no default
  collection, a locked collection, any reply that asks for a prompt, any D-Bus error, and
  no answer within 5 seconds. Its message never holds the token.
- Holk never opens an unlock prompt. The daemon may run with no user at the screen.

| Result        | `tokenState`                           | `POST /api/config` with a token, `POST /api/delete` of a client |
| ------------- | -------------------------------------- | --------------------------------------------------------------- |
| No item       | `missing`                              | Continues                                                       |
| Not available | `unchecked`; the next poll tries again | 503                                                             |

- Before a write or delete, the daemon reads the old tokens of all affected connections. If
  a later step fails, it puts them back. This keeps "nothing is saved" true for a request
  with several tokens.
- A save without a new token does not open the keyring, so it works on every platform.

## Consequences

- Easier: no dependency and no native binary. The keyring part of the SPEC 14 bundling risk
  closes.
- Harder: we own the Secret Service calls. macOS and Windows users get AI usage only.
- Risk: a login without a password (fingerprint, auto-login) can leave the keyring locked
  (unverified). Holk then gives 503 until the user or another app unlocks it.
- Risk: other processes of the same user can watch the session bus or ask an unlocked
  keyring for the token (unverified). Encrypting the session would not stop the second.
- Risk: KWallet and KeePassXC are untested. If they ask for a prompt on each call, Holk
  does not work with them.
- Risk: if the keyring fails halfway through a request, putting tokens back can fail too.
- First step of the work: test set, get, replace, delete and a locked collection on a
  private bus with a throwaway keyring. If that fails, stop and use option A. That needs
  approval for the dependency.

## SPEC changes

- SPEC 3, "Tested support for macOS and Windows": add that the keyring, and so providers,
  work on Linux only in version 1.
- SPEC 5, `GET /api/config` and `POST /api/config`: say that a locked keyring, and any
  platform other than Linux, counts as "not available".
- SPEC 14, "Not verified": remove the native keyring module line. Add: a locked keyring,
  KWallet and KeePassXC.
