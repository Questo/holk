# 0008. Web UI: plain TypeScript, bundled by `rolldown`, served from memory

Status: accepted

## Context

Build step 6 ([SPEC 13](../SPEC.md#13-build-order)) starts with the
[clients screen](../ux/clients.md). `packages/web` is empty, and
[ADR 0004](0004-bundle-holk-package.md) left its static files open. Security rules are in
[SPEC 11](../SPEC.md#11-security).

Facts (checked 2026-12-24):

- The clients prototype is 566 lines of plain JS plus 83 shared lines. It builds HTML
  strings, and each value needs a hand-written `esc()` call.
- The assets are `owl.png` (997 kB) and `FamiljenGrotesk.ttf` (90 kB). The font license
  (OFL) must ship with the font.
- The prototype sets colors with `style="--paint:..."`. A Content Security Policy (CSP) of
  `style-src 'self'` blocks `style` attributes, but not `element.style.setProperty()`
  ([MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/style-src)).
- `form-action`, `base-uri` and `frame-ancestors` are not fetch directives, so
  `default-src` does not cover them
  ([MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy)).
- `rolldown` 1.4.0 is installed and has a `browser` platform option (type definitions). Not
  run for web code: unverified.
- Vitest runs in Node here, without a DOM. No DOM library is installed.
- `npm view`: `preact` 11.3.0 is 634 kB with no dependencies. `happy-dom` 21.0.4 is 9.2 MB
  with 7. `jsdom` 31.3.0 is 7.1 MB with 19. `@playwright/test` also needs a browser.

| UI code               | New dependency | Cost                                                                                        |
| --------------------- | -------------- | ------------------------------------------------------------------------------------------- |
| A. Plain TypeScript   | None           | We write a small escaping helper, and we keep focus and open lists alive on redraw.         |
| B. `preact`           | `preact`       | It handles redraws and escaping. The prototype must be rewritten as components.             |
| C. Prototype JS as is | None           | No types and no bundling. Global scripts in a fixed order, and one missed `esc()` is a bug. |

| Assets in the package   | Cost                                                                           |
| ----------------------- | ------------------------------------------------------------------------------ |
| A. Files in `dist/web`  | A copy step, and a third entry in `files`.                                     |
| B. Inlined in `holk.js` | A code generator, and about 1.4 MB of base64 that every CLI command must load. |

## Decision

Use option A in both tables. Add no dependency.

**Code**

- One HTML file per screen in `packages/web/static`, with the CSS, font, font license and
  owl. One entry per screen in `packages/web/src`, for example `clients.ts`.
- One `html` tagged template escapes every value, unless the value is itself an `html`
  result. Only its results go into `innerHTML`.
- Colors and widths go in `data-*` attributes. After a redraw, the entry applies them with
  `style.setProperty()`. No `style` attributes, inline scripts or inline handlers.
- A poll redraws only if the HTML changed, keeps focus, and waits while a list is in use.
  It never redraws a form.
- `web` declares the API types that it reads, in one file. `shared` does not change.

**Build**

- `tsc -b` compiles `web`. The `rolldown` config of `apps/holk` gets one more build:
  platform `browser`, ESM, output in `apps/holk/dist/web`. The config first empties that
  folder and copies `packages/web/static` into it. `files` gets `dist/web`.

**Serving**

- `apps/holk` finds `dist/web` from `import.meta.url` and passes it to the daemon as
  `webDir`. The daemon does not import `@holk/web`.
- The daemon reads the folder once, at start, into a map from URL path to content and type.
  A request only looks up the map, so no request path reaches the filesystem. A missing
  folder stops the start with an error.
- The lookup runs after the `Host` and `Origin` checks and the `/api` routes. `GET` only.
- `/` redirects to `/clients.html` until the dashboard screen adds `index.html`. Without
  `webDir` (daemon tests), the placeholder page stays until then.
- Every response, also from `/api`, has `X-Content-Type-Options: nosniff`,
  `Cache-Control: no-cache` and this CSP:

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self';
connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

**Tests**

- Only entry files touch `document`. All other modules (queue, validation, drafts, request
  bodies, HTML output) are pure and run in Vitest as it is.
- Server tests cover types, headers, `Host` and `Origin` checks, and unknown and `..` paths.
- The packed-tarball test starts the installed package and gets each page and each file
  that it names.
- Focus, events, layout and CSP errors get a manual check in a real browser, on each UI pull
  request.

## Consequences

- Easier: no new dependency, and most prototype code and CSS carries over. The CSP blocks
  injected scripts, framing and requests to other hosts.
- Harder: a UI change needs `pnpm build` and a daemon restart. There is no hot reload.
- Risk: no automated test covers events and focus. If such bugs keep coming, propose a DOM
  library or Playwright in a new ADR.
- Risk: the dashboard redraws every 2 seconds with more open state than this screen. If the
  redraw rules grow, propose `preact` in a new ADR. The pure modules stay.
- Risk: the API types in `web` can drift from the daemon. No compiler check finds it.
- Risk: the CSP and the copy step are not tested yet. Check both in the first pull request.
- The npm package grows by about 1.1 MB, mostly the owl.

## SPEC changes

- SPEC 5, Web API, the `GET /` item: replace with "`GET /` redirects to `/clients.html`
  until the dashboard screen exists. Other `GET` paths outside `/api` return a web file from
  a fixed set that the daemon reads at start, or 404."
- SPEC 5, Tooling: add "Web UI: TypeScript without a framework, bundled with `rolldown`
  (ADR 0008)."
- SPEC 11: add "Every response has a Content Security Policy that allows only the daemon's
  own files, blocks inline scripts and styles, and blocks framing (ADR 0008)."
