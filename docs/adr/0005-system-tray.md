# 0005. System tray: built-in OS facilities, no tray package

Status: accepted

## Context

While the daemon runs, Holk shows a tray icon on Linux, Windows and macOS, later with a
menu. The tray is optional and thin ([SPEC 5](../SPEC.md#5-architecture)). Native modules
are a bundling risk ([SPEC 14](../SPEC.md#14-facts), [ADR 0004](0004-bundle-holk-package.md)).
macOS and Windows are not tested in version 1 ([SPEC 3](../SPEC.md#3-non-goals-version-1)).

Facts (checked 2026-12-24 with `npm view`, project sources and docs). Nothing was run:
every option is untested, on all three platforms.

- Node has no tray or D-Bus API. `node:net` can open the D-Bus session socket.
- Linux: an item serves D-Bus properties and registers with a StatusNotifierWatcher. The
  icon can be raw ARGB32 pixels, `IconPixmap`
  ([spec](https://specifications.freedesktop.org/status-notifier-item/latest-single/)).
  The menu is a second D-Bus interface, `com.canonical.dbusmenu`.
- The developer machine now runs GNOME Shell 50.6 with the AppIndicator extension 64. The
  watcher is on the bus. The extension draws an icon only if the item has a `Menu` path
  ([source](https://github.com/ubuntu/gnome-shell-extension-appindicator/blob/master/appIndicator.js)).
- Windows: PowerShell 5.1 [ships in Windows](https://learn.microsoft.com/en-us/powershell/scripting/what-is-windows-powershell).
  The .NET Framework class
  [`NotifyIcon`](https://learn.microsoft.com/en-us/dotnet/api/system.windows.forms.notifyicon)
  gives icon and menu. The default execution policy blocks script files, not commands. Under
  AppLocker or App Control, PowerShell allows only
  [listed types](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_language_modes).
  `NotifyIcon` is not one, so there the tray fails.
- macOS: `osascript` runs JavaScript with an
  [Objective-C bridge](https://developer.apple.com/library/archive/releasenotes/InterapplicationCommunication/RN-JavaScriptForAutomation/Articles/OSX10-10.html).
  A [public example](https://gist.github.com/uchcode/ab9c38d6f21b8a22a391feb55bfe615a) makes
  a status item with a menu, as an app bundle. Plain `osascript` is unverified.
- `@trayjs/trayjs` 0.0.10 links `libayatana-appindicator3` on Linux (build script). This
  machine has only `libappindicator3.so.1`, so it should not start here (not run).

| Option                        | Installs                                                                         | Maintenance and license                                                              | Cost                                                                          |
| ----------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| A. OS built-ins, own D-Bus    | Nothing                                                                          | Ours                                                                                 | About 200 lines of D-Bus code and two small scripts (estimate).               |
| B. A, with `dbus-native` 0.16 | 0.4 MB plus `xml2js` (3.4 MB), `sax`, `xmlbuilder`. Pure JS                      | MIT, pre-1.0, active (last release 2026-10-28), one npm maintainer                   | Less D-Bus code. Four packages inside the process that reads tokens.          |
| C. `@trayjs/trayjs`           | 19 kB plus one native helper (24 to 174 kB) for x64 or arm64. No install script  | Apache-2.0. Ten versions in three days, last commit 2026-02-11. 134 downloads a week | Little code. Needs GTK 3 and the Ayatana library on Linux. PNG and ICO files. |
| D. `systray2` 2.1.4           | 11.5 MB. One Go helper per OS, all three in every install. No ARM-specific build | MIT. Last release 2021-10-14, last push 2023-05. 29,789 downloads a week             | Little code, old binaries. Linux libraries unverified. PNG and ICO files.     |
| E. `electron` 45              | 121 to 159 MB download (zip)                                                     | MIT, very active                                                                     | A second runtime for one icon.                                                |

`node-tray` 2.0.5 is out: it runs `node-gyp rebuild` at install, so users need a compiler.
C, D and E stay external under ADR 0004: npm installs them, `rolldown` does not inline them.

## Decision

Use option A. All code is in `packages/os`, behind one function that starts the tray and
returns a stop function. It never throws. On failure it logs one warning.

- **Linux**: a minimal D-Bus client on `node:net`, in the daemon process. It registers
  again when the watcher appears later, for example at login or after a shell restart.
- **Windows**: a hidden `powershell.exe` child process that uses `NotifyIcon`. Pass the
  script as plain text, not with `-EncodedCommand`.
- **macOS**: an `osascript -l JavaScript` child process that uses `NSStatusItem`.
- A child process prints one line per menu click. The daemon ignores unknown lines. The
  child exits when the daemon stops, also after a crash.
- Scripts are string constants, so `rolldown` inlines them. `files` does not change.
- **Icon**: one square 32x32 RGBA pixel constant. Linux gets the pixels as ARGB32. Windows
  and macOS get a PNG that the code encodes with `node:zlib`; Windows converts it with
  `Bitmap.GetHicon`. No `.ico`, `.icns` or asset file. The icon is the Pellet owl; the
  owner confirmed on 2026-12-24 that it may ship.
- Quit calls the daemon's own close function. There is no new HTTP endpoint.

Fallback: if the D-Bus client does not work on GNOME, or grows past about 600 lines,
stop and use option B. That needs approval for the dependency.

Amended 2026-12-24: the limit was about 250 lines, then 400. Codec and connection need
about 500 with their bounds and error handling, so the owner raised it and kept option A.

## Consequences

- Easier: no dependency, no native binary, no install size, no icon files. The tray part
  of the SPEC 14 bundling risk closes.
- Harder: we own a small binary protocol client and three platform paths.
- Risk: Windows and macOS code ships untested. A break there shows as a missing icon.
- Risk: security tools on managed laptops may flag a hidden PowerShell process
  (unverified). App Control blocks the tray there. The daemon keeps running.
- Risk: the PowerShell process may use tens of MB of memory (unverified).
- Risk: a full-color icon may look wrong in the macOS menu bar. A template image there is
  [black and clear only](https://developer.apple.com/documentation/appkit/nsimage/istemplate).
- Risk: other processes of the same user can call Quit over D-Bus. They can already call
  `POST /api/shutdown`.
- The autostart (step 8) must not restart the daemon after a clean exit, or Quit has no
  effect.
- The planned issue split holds with one change: split the `os` icon and menu work per
  platform. The Linux icon issue must also serve an empty menu, or GNOME shows no icon.

## SPEC changes

- SPEC 5, "Tray": add the menu items "Open dashboard" and "Quit". The SPEC does not name
  them today. Say that on Windows and macOS the tray runs in a small helper process.
- SPEC 9: mark the 1-hour pause as a later step.
- SPEC 14, "Not verified": remove "tray" from the native modules line. Add: tray on
  Windows and macOS.
