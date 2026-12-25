// The built Clients & projects page in a real browser, against a fake daemon.
// Needs `pnpm build` and HOLK_CHROME, the path of a Chromium. Skips without it.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const chrome = process.env.HOLK_CHROME;

describe.skipIf(!chrome)(
  "ignore folders in the browser",
  { timeout: 30_000 },
  () => {
    let db: {
      folders: string[];
      ignored: string[];
      fail: boolean;
      down: boolean;
      noSessions?: boolean;
    };
    let posts: unknown[] = [];
    const reset = (folders: string[], ignored: string[] = []) => {
      db = { folders, ignored, fail: false, down: false };
      posts = [];
    };
    let server: Server;
    let browser: ChildProcess;
    let ws: WebSocket;
    let profile: string;
    let base: string;
    const errors: string[] = [];
    let id = 0;
    const waiting = new Map<number, (result: any) => void>();

    const send = (method: string, params: object = {}) =>
      new Promise<any>((resolve) => {
        waiting.set(++id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    const run = async (expression: string) =>
      (await send("Runtime.evaluate", { expression, returnByValue: true }))
        .result.value;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    beforeAll(async () => {
      server = createServer((req, res) => {
        const url = (req.url ?? "").split("?")[0] ?? "";
        const json = (body: unknown, status = 200) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        };
        if (url.startsWith("/api/")) {
          if (db.down) return req.socket.destroy();
          if (url === "/api/config")
            return json({
              mascot: true,
              clients: [{ id: "a", name: "Acme" }],
              projects: [{ id: "p", clientId: "a", name: "Web" }],
              ignoredPaths: db.ignored,
            });
          if (url === "/api/sessions" && db.noSessions)
            return json({ error: "busy" }, 500);
          if (url === "/api/sessions")
            return json({
              sessions: db.folders
                .filter((p) => !db.ignored.includes(p))
                .map((path, i) => ({
                  id: path,
                  path,
                  branch: null,
                  projectId: null,
                  lastTime: Date.now() - (i + 1) * 60_000,
                })),
            });
          let body = "";
          req.on("data", (chunk) => (body += chunk));
          req.on("end", () => {
            const { path, ignored } = JSON.parse(body);
            posts.push({ url, path, ignored });
            if (db.fail) return json({ error: "nope" }, 409);
            db.ignored = db.ignored.filter((p) => p !== path);
            if (ignored) db.ignored.push(path);
            res.writeHead(204).end();
          });
          return;
        }
        const name = basename(url);
        const file = ["../../static", "../../dist"]
          .map((dir) => new URL(`${dir}/${name}`, import.meta.url))
          .find((u) => existsSync(u));
        if (!name || !file) return res.writeHead(404).end();
        const types: Record<string, string> = {
          html: "text/html",
          js: "text/javascript",
          css: "text/css",
        };
        res.writeHead(200, {
          "content-type":
            types[name.split(".").pop() ?? ""] ?? "application/octet-stream",
        });
        res.end(readFileSync(file));
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}/clients.html`;

      profile = mkdtempSync(join(tmpdir(), "holk-chrome-"));
      // Nothing of the user's: no home, no keyring, no window.
      browser = spawn(
        chrome as string,
        [
          "--headless=new", // a full Chromium, unlike the headless shell, needs it
          "--password-store=basic",
          // No network: only the fake daemon on 127.0.0.1.
          "--disable-background-networking",
          "--disable-component-update",
          "--disable-sync",
          "--no-first-run",
          "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
          "--remote-debugging-port=0",
          `--user-data-dir=${profile}`,
          "about:blank",
        ],
        {
          env: {
            PATH: process.env.PATH,
            HOME: profile,
            XDG_CONFIG_HOME: join(profile, "config"),
            XDG_CACHE_HOME: join(profile, "cache"),
            XDG_DATA_HOME: join(profile, "data"),
            XDG_STATE_HOME: join(profile, "state"),
            XDG_RUNTIME_DIR: profile,
          },
        },
      );
      const port = await new Promise<string>((resolve, reject) => {
        browser.once("error", reject);
        browser.once("exit", (code) =>
          reject(new Error(`Chrome exited with ${code}`)),
        );
        browser.stderr?.on("data", (data) => {
          const found = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(String(data));
          if (found?.[1]) resolve(found[1]);
        });
      });
      const targets = (await (
        await fetch(`http://127.0.0.1:${port}/json`)
      ).json()) as { type: string; webSocketDebuggerUrl: string }[];
      ws = new WebSocket(
        targets.find((t) => t.type === "page")?.webSocketDebuggerUrl as string,
      );
      await new Promise((r) => (ws.onopen = r));
      ws.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.method === "Runtime.exceptionThrown")
          errors.push(message.params.exceptionDetails.exception?.description);
        if (message.method === "Page.javascriptDialogOpening")
          errors.push("dialog opened");
        waiting.get(message.id)?.(message.result);
      };
      await send("Runtime.enable");
      await send("Page.enable");
    }, 30_000);

    afterAll(async () => {
      ws?.close();
      // A failed spawn has no pid and never exits.
      if (
        browser?.pid &&
        browser.exitCode === null &&
        browser.signalCode === null
      ) {
        const gone = new Promise((r) => browser.once("exit", r));
        browser.kill();
        await gone;
      }
      server?.closeAllConnections();
      server?.close();
      if (profile)
        rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    });

    const open = async () => {
      await send("Page.navigate", { url: "about:blank" });
      await send("Page.navigate", { url: base });
      await sleep(600);
    };
    const click = async (selector: string) => {
      const found = await run(
        `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e?.focus(); e?.click(); return !!e; })()`,
      );
      expect(found, selector).toBe(true);
      await sleep(500);
    };
    const snap = () =>
      run(`(() => {
      const f = document.activeElement;
      return {
        say: document.querySelector("#say").textContent,
        answers: [...document.querySelector("#answers").children].map((e) => e.textContent),
        h2: [...document.querySelectorAll("#work h2")].map((e) => e.textContent),
        ignored: [...document.querySelectorAll(".rows.ignored li > span")].map((e) => e.textContent),
        errors: [...document.querySelectorAll("#work > p")].map((e) => e.previousElementSibling.textContent + ": " + e.textContent),
        off: [...document.querySelectorAll("[data-act]")].map((e) => e.disabled),
        focus: f.dataset.act ?? f.dataset.pick ?? f.getAttribute("href"),
      };
    })()`);
    const rowIgnore = (path: string) =>
      `#work li[data-row="folder:${path}"] [data-act^="ignore:"]`;

    it("ignores from a row and the bubble, then stops ignoring, moving focus", async () => {
      reset(["/w/a", "/w/b", "/w/c"]);
      await open();

      await click(rowIgnore("/w/a"));
      expect(posts).toEqual([
        { url: "/api/ignore", path: "/w/a", ignored: true },
      ]);
      expect(await snap()).toMatchObject({
        say: "Done. I no longer show or count a. You can undo this under Ignored folders.",
        answers: ["Next"],
        ignored: ["/w/a"],
        focus: "folder:/w/b", // the next row's first button
      });
      await sleep(2500); // a poll keeps both
      expect(await snap()).toMatchObject({
        answers: ["Next"],
        focus: "folder:/w/b",
      });

      await click("#answers [data-pick]");
      await click('#answers [data-act^="ignore:"]');
      // From the bubble, focus goes to "Next".
      expect(await snap()).toMatchObject({
        ignored: ["/w/a", "/w/b"],
        answers: ["Next"],
        focus: "folder:/w/c",
      });

      await click(rowIgnore("/w/c"));
      expect(await snap()).toMatchObject({
        answers: [],
        focus: "#add",
        h2: ["Acme", "Ignored folders 3"],
      });

      const before = await snap();
      await click(".rows.ignored li > span");
      expect(await snap()).toMatchObject({
        say: before.say,
        answers: before.answers,
      });

      await click('[data-act="unignore:/w/a"]');
      expect(await snap()).toMatchObject({
        say: "Done. I count /w/a again.",
        answers: [],
        h2: ["Folders without a project 1", "Acme", "Ignored folders 2"],
        focus: "unignore:/w/b",
      });
      await click('[data-act="unignore:/w/c"]');
      expect(await snap()).toMatchObject({ ignored: ["/w/b"], focus: "#add" });
      await click('[data-act="unignore:/w/b"]');
      expect(await snap()).toMatchObject({
        ignored: [],
        focus: "#add",
        h2: ["Folders without a project 3", "Acme"],
      });
      expect(errors).toEqual([]);
    });

    it("keeps the row on failure and disables the buttons without a daemon", async () => {
      reset(["/w/a"], ["/o"]);
      await open();
      db.fail = true;
      await click(rowIgnore("/w/a"));
      expect(await snap()).toMatchObject({
        errors: ["Folders without a project 1: Could not ignore: nope"],
        ignored: ["/o"],
      });
      await click('[data-act="unignore:/o"]');
      expect(await snap()).toMatchObject({
        errors: ["Ignored folders 1: Could not stop ignoring: nope"],
        ignored: ["/o"],
      });

      db.down = true;
      await sleep(2600);
      const { off } = await snap();
      expect(off.length).toBeGreaterThanOrEqual(3); // bubble, row, ignored row
      expect(off).not.toContain(false);
      db.down = false;
      await sleep(2600);
      expect((await snap()).off).not.toContain(true);
      expect(errors).toEqual([]);
    });

    it("reads the folders again on a poll when the ignored list has moved on", async () => {
      reset(["/o", "/w/a"], ["/o"]);
      await open();
      db.noSessions = true;
      await click('[data-act="unignore:/o"]');
      expect((await snap()).h2[0]).toBe("Folders without a project 1");
      db.noSessions = false;
      await sleep(2600);
      expect((await snap()).h2[0]).toBe("Folders without a project 2");

      db.ignored = ["/o"]; // as from another tab
      await sleep(4600);
      expect((await snap()).h2[0]).toBe("Folders without a project 1");
      db.ignored = [];
      await sleep(4600);
      expect((await snap()).h2[0]).toBe("Folders without a project 2");
      expect(errors).toEqual([]);
    });

    it("puts Stop ignoring beside the path when wide, under it when narrow", async () => {
      const layout = async (width: number) => {
        await send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await open();
        return run(`(() => {
          const li = document.querySelector(".rows.ignored li");
          const path = li.firstElementChild.getBoundingClientRect();
          const button = li.lastElementChild.getBoundingClientRect();
          return {
            under: button.top >= path.bottom,
            left: Math.round(button.left - path.left),
            overflow: document.documentElement.scrollWidth > innerWidth,
          };
        })()`);
      };
      reset([], [`/w/${"long-folder-name/".repeat(8)}end`]);
      try {
        expect(await layout(1200)).toMatchObject({
          under: false,
          overflow: false,
        });
        for (const width of [860, 390])
          expect(await layout(width)).toEqual({
            under: true,
            left: 0,
            overflow: false,
          });
      } finally {
        await send("Emulation.clearDeviceMetricsOverride");
      }
    });

    it("sends a path with quotes and markup unchanged, both ways", async () => {
      const odd = '/w/q"x <y> & z';
      reset([odd]);
      await open();
      await click('#answers [data-act^="ignore:"]');
      expect(await snap()).toMatchObject({
        ignored: [odd],
        answers: [],
        focus: "#add",
      });
      await click(".rows.ignored [data-act]");
      expect(posts).toEqual([
        { url: "/api/ignore", path: odd, ignored: true },
        { url: "/api/ignore", path: odd, ignored: false },
      ]);
      expect(errors).toEqual([]);
    });
  },
);
