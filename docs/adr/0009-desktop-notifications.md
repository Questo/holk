# 0009. Desktop notifications: own D-Bus client, Linux only in version 1

Status: accepted (2026-12-24)

## Context

The daemon must show a desktop notification for some events, and a click must open a URL
([SPEC 9](../SPEC.md#9-notifications), [build step 5](../SPEC.md#13-build-order)). This ADR
covers the technology only, not the text or which events notify.

Facts (checked 2026-12-24):

- `packages/os` has a D-Bus client (ADR 0005) whose codec covers the `Notify` call. It also
  has `openUrl`, which accepts only `http` and `https`.
- This machine now runs GNOME Shell 50.6. Its server reports `actions`, `body` and
  `body-markup`. Tested here: our client got a notification id in 41 ms and received
  `NotificationClosed`. A real click is not tested.
- [Spec 1.3](https://specifications.freedesktop.org/notification/latest-single/): the action
  key `default` is usually invoked by a click on the notification. Clients should not assume
  that the server sends `ActionInvoked`.
- GNOME sends the signals only to the connection that sent the notification (tested for
  `NotificationClosed`, source for `ActionInvoked`). That connection must stay open.
- `mako` broadcasts the signals, so a client needs an `AddMatch` rule (source, not run).
- A NUL character in a string makes the bus close the connection (tested).
- Windows: a toast can carry a URL with
  [protocol activation](https://learn.microsoft.com/en-us/uwp/schemas/tiles/toastschema/element-toast).
  Holk would not hear the click. An `https` URL there is unverified. A desktop app needs a
  [Start menu shortcut](https://learn.microsoft.com/en-us/windows/win32/shell/enable-desktop-toast-with-appusermodelid)
  with an AppUserModelID.
- macOS: `display notification` in `osascript` documents no click callback. A click may open
  Script Editor (community reports, unverified).
- Notifications come only from provider events, and providers work on Linux only (ADR 0006).
  Notifier code for macOS or Windows could not run in version 1.

| Option                                   | Installs                                          | Cost                                                                                        |
| ---------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| A. Own D-Bus on Linux, none elsewhere    | Nothing                                           | About 100 lines on the existing client (estimate). No notifications on macOS and Windows.   |
| B. `notify-send --action`                | Nothing, but the tool may be missing (unverified) | One child process per notification, alive until it is clicked or closed. Linux only.        |
| C. `node-notifier` 12.1.0, all platforms | 6.2 MB, 2 dependencies, MIT                       | First runtime dependency. Not run here. macOS and Windows code that version 1 cannot reach. |

## Decision

Use option A. `packages/os` exports `startNotifier({ warn, onClick })`. It returns
`notify({ title, body, url, id? })` and `stop()`.

- **Connection**: opened at the first notification and kept open. If it breaks, the next
  notification opens a new one. An `AddMatch` rule covers servers that broadcast.
- **Click**: each notification has one action, `default`. The notifier keeps a map from the
  server's notification id to `{ url, id }`, ignores other notification ids, and calls
  `onClick({ url, id })`. It drops the entry when the notification closes. `id` is the news
  item id. A summary has none.
- **Text**: titles and bodies come from other people. The notifier removes NUL, and escapes
  `&`, `<` and `>` in the body if the server reports `body-markup`.
- **Failure**: `notify` never throws and never blocks the poller. No bus, no server, or no
  answer in 5 seconds gives a warning without the title, body or URL.
- **No `actions` capability**: the notification still shows. A click does nothing.
- **macOS and Windows**: one warning, no notification, as `tray.ts` does. A later ADR adds
  them together with a keyring.
- **Injection**: `DaemonOptions` gets an optional `notify` function, as for `keyring`. In
  `apps/holk`, `Ctx` gets a required `startNotifier`, so no test can reach the real one.
  In `onClick`, `apps/holk` calls `openUrl(url)` and, when there is an `id`, the daemon's
  `markRead(id)`, the same store write as `POST /api/read`. It calls `stop()` after the daemon
  stops.
- **Contract**: `packages/shared` does not change. The message is plain data, not a callback,
  so a Windows toast can carry the URL later.

## Consequences

- Easier: no dependency and no child process per notification. The daemon has no OS code.
- Harder: we own the protocol code. macOS and Windows get no notifications.
- Risk: a notification that outlives the daemon stays on screen (GNOME source), but a click
  on it does nothing. The dashboard still has the item.
- Risk: on Wayland the browser may open the URL without coming to the front (unverified). If
  so, pass the server's `ActivationToken` to `xdg-open` as `XDG_ACTIVATION_TOKEN`. That
  effect is also unverified.
- Risk: `mako` and KDE are not tested.
- `notify` returns no result, so the daemon cannot retry a notification that failed.
- First step of the work: on GNOME, click a real notification and check that the browser
  opens. If no click arrives, stop and report.

## SPEC changes

- SPEC 3, "Tested support for macOS and Windows": add that notifications also work on Linux
  only in version 1.
- SPEC 9, "A click opens the PR or comment URL": replace "Where the OS cannot report clicks,
  the notification opens the dashboard item" with "Where the server cannot report clicks, a
  click does nothing".
- SPEC 14, "Verified": the machine now runs GNOME Shell 50.6, not Sway. Its notification
  server is GNOME Shell, not `mako`, and it reports `actions`.
- SPEC 14, "Not verified": keep the click line until the first step passes. Replace "Click
  support on macOS and Windows" with "Notifications on macOS and Windows". Add `mako`.
