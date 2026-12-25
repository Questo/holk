// The built dashboard in a real browser, against a fake daemon (issue 250).
// Needs `pnpm build` and HOLK_CHROME, the path of a Chromium. Skips without it.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const chrome = process.env.HOLK_CHROME;

describe.skipIf(!chrome)(
  "ignore a folder from the dashboard",
  { timeout: 40_000 },
  () => {
    let db: {
      folders: string[];
      ignored: string[];
      projects: boolean;
      fail: boolean;
      down: boolean;
      /** Each GET answers this late, with the data of the time it was asked. */
      delay: number;
    };
    let posts: unknown[] = [];
    let gets = 0;
    const reset = (folders: string[], projects = true) => {
      db = {
        folders,
        ignored: [],
        projects,
        fail: false,
        down: false,
        delay: 0,
      };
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

    const usage = (groupBy: string | null) => {
      const n = db.folders.filter((p) => !db.ignored.includes(p)).length;
      if (!n) return [];
      return [
        {
          clientId: null,
          ...(groupBy !== "client" && { projectId: null }),
          ...(groupBy === "ticket" && { ticket: null }),
          input: n * 1000,
          output: 0,
          cacheWrite: 0,
          cacheRead: 0,
          cost: n,
          unpricedModels: [],
          activeMs: n * 60_000,
        },
      ];
    };
    const sessions = () =>
      db.folders
        .filter((p) => !db.ignored.includes(p))
        .map((path, i) => ({
          id: path,
          state: "waiting",
          path,
          branch: "main",
          clientId: path === "/w/proj" ? "a" : null,
          projectId: path === "/w/proj" ? "p" : null,
          ticket: null,
          firstTime: Date.now() - 3_600_000,
          lastTime: Date.now() - (100 - i) * 60_000, // the first waited longest
          input: 1000,
          output: 0,
          cacheWrite: 0,
          cacheRead: 0,
          cost: 1,
          unpricedModels: [],
          activeMs: 60_000,
        }));

    beforeAll(async () => {
      server = createServer((req, res) => {
        const [url = "", query] = (req.url ?? "").split("?");
        const json = (body: unknown, status = 200, delay = 0) => {
          const text = JSON.stringify(body);
          setTimeout(() => {
            res.writeHead(status, { "content-type": "application/json" });
            res.end(text);
          }, delay);
        };
        if (url.startsWith("/api/")) {
          if (db.down) return req.socket.destroy();
          if (req.method === "GET") {
            gets++;
            const body =
              url === "/api/config"
                ? {
                    mascot: true,
                    clients: db.projects ? [{ id: "a", name: "Acme" }] : [],
                    projects: db.projects
                      ? [{ id: "p", clientId: "a", name: "Web" }]
                      : [],
                    ignoredPaths: db.ignored,
                  }
                : url === "/api/sessions"
                  ? { sessions: sessions() }
                  : url === "/api/news"
                    ? { items: [], failedRepos: [] }
                    : {
                        rows: usage(new URLSearchParams(query).get("groupBy")),
                      };
            return json(body, 200, db.delay);
          }
          let body = "";
          req.on("data", (chunk) => (body += chunk));
          req.on("end", () => {
            const { path, ignored } = JSON.parse(body);
            posts.push({ url, path, ignored });
            if (db.fail) return json({ error: "nope" }, 409);
            db.ignored.push(path);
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
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}/index.html`;

      profile = mkdtempSync(join(tmpdir(), "holk-chrome-"));
      // Nothing of the user's: no home, no keyring, no window.
      browser = spawn(
        chrome as string,
        [
          "--headless=new",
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
      await sleep(800);
    };
    const click = async (selector: string, wait = 500) => {
      const found = await run(
        `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e?.focus(); e?.click(); return !!e; })()`,
      );
      expect(found, selector).toBe(true);
      await sleep(wait);
    };
    const snap = () =>
      run(`(() => {
      const f = document.activeElement;
      const text = (s) => document.querySelector(s).textContent;
      return {
        say: text("#say"),
        banner: text("#banner"),
        work: text("#needs") + text("#sessions") + text("#usage"),
        usage: text("#usage"),
        answers: [...document.querySelector("#answers").children].map((e) => e.tagName + " " + e.textContent),
        buttons: [...document.querySelectorAll('[data-act^="ignore:"]')].map((e) => ({
          path: e.dataset.act.slice(7),
          in: e.closest("#answers") ? "bubble" : e.closest("#usage") ? "usage" : "other",
          name: e.textContent,
          off: e.disabled,
          after: e.previousElementSibling?.tagName,
        })),
        focus: f.dataset.act ?? f.dataset.pick ?? f.getAttribute("name") ?? f.tagName,
      };
    })()`);
    const bubble = '#answers [data-act^="ignore:"]';
    const inUsage = (path: string) => `#usage [data-act="ignore:${path}"]`;
    const openUnassigned = () => click(`#usage [data-key='[""]'] > summary`);

    it("offers Ignore only without a project, ignores from the bubble and moves focus", async () => {
      reset(["/w/aa", "/w/bb", "/w/proj"]);
      await open();
      const first = await snap();
      expect(first.buttons).toEqual(
        [
          ["/w/aa", "bubble"],
          ["/w/aa", "usage"],
          ["/w/bb", "usage"],
        ].map(([path, where]) => ({
          path,
          in: where,
          name: `Ignore ${path}`,
          off: false,
          after: "SELECT",
        })),
      );

      await click(bubble);
      expect(posts).toEqual([
        { url: "/api/ignore", path: "/w/aa", ignored: true },
      ]);
      const after = await snap();
      expect(after.say).toContain(
        "Done. I no longer show or count aa. You can undo this on Clients & projects.",
      );
      expect(after.work).not.toContain("/w/aa");
      expect(after.focus).toBe("/w/bb"); // "Next"
      expect(after.answers).toEqual(["BUTTON Next"]);

      await click("#answers [data-pick]");
      await click(bubble);
      await click("#answers [data-pick]"); // the project's session
      expect((await snap()).buttons).toEqual([]);

      reset(["/w/aa"]);
      await open();
      await click(bubble);
      expect((await snap()).focus).toBe("H1"); // no "Next"
      expect(errors).toEqual([]);
    });

    it("moves focus from the usage list: next Assign list, Unassigned row, range button", async () => {
      reset(["/w/aa", "/w/bb"]);
      await open();
      await openUnassigned();
      await click(inUsage("/w/aa"));
      expect((await snap()).focus).toBe("assign:/w/bb");
      reset(["/w/aa", "/w/bb"]);
      await open();
      await click(inUsage("/w/bb")); // last directory, others remain
      expect((await snap()).focus).toBe("SUMMARY");
      reset(["/w/aa"]);
      await open();
      await click(inUsage("/w/aa")); // the Unassigned row goes too
      await sleep(500);
      expect((await snap()).focus).toBe("days:1");
      expect(errors).toEqual([]);
    });

    it("updates the usage figures although focus lands on the next Assign list", async () => {
      reset(["/w/aa", "/w/bb"]);
      await open();
      await openUnassigned();
      expect((await snap()).usage).toContain("2.0k tokens");
      await click(inUsage("/w/aa"));
      await sleep(4500); // two polls
      expect((await snap()).usage).not.toContain("2.0k");
    });

    it("shows only the link, no Ignore, in the greeting bubble", async () => {
      reset(["/w/aa"], false);
      await open();
      expect((await snap()).answers).toEqual(["A Add your first project"]);
    });

    it("shows Ignore beside the link in usage without projects", async () => {
      reset(["/w/aa"], false);
      await open();
      expect((await snap()).buttons).toMatchObject([
        { in: "usage", after: "A" },
      ]);
    });

    it("keeps everything on failure, disables without a daemon", async () => {
      reset(["/w/aa"]);
      await open();
      const first = await snap();

      db.fail = true;
      await click(bubble);
      const failed = await snap();
      expect(failed.banner).toBe("Could not ignore: nope");
      expect(failed.buttons).toHaveLength(2);
      expect(failed.say).toBe(first.say);

      db.down = true;
      await sleep(2600);
      const down = await snap();
      expect(down.buttons.map((b: any) => b.off)).toEqual([true, true]);
      expect(errors).toEqual([]);
    });

    it("takes a second Ignore during the first re-read and does not move focus again", async () => {
      reset(["/w/aa", "/w/bb", "/w/cc"]);
      await open();
      await openUnassigned();
      db.delay = 1500;
      await click(inUsage("/w/aa"), 100);
      expect((await snap()).focus).toBe("assign:/w/bb"); // at once
      await click(inUsage("/w/bb"), 100);
      expect(posts).toHaveLength(2);
      const both = await snap();
      expect(both.focus).toBe("assign:/w/cc");
      expect(both.work).not.toMatch(/\/w\/(aa|bb)/);
      await run(`document.querySelector('[data-act="days:1"]').focus()`);
      await sleep(7000);
      const later = await snap();
      expect(later.focus).toBe("days:1");
      expect(later.work).not.toMatch(/\/w\/(aa|bb)/);
      expect(errors).toEqual([]);
    });

    it("is not undone by a poll that was already in flight", async () => {
      reset(["/w/aa", "/w/bb"]);
      await open();
      db.delay = 1500;
      const before = gets;
      while (gets === before) await sleep(20); // a poll has just left
      await click(bubble, 0);
      for (let i = 0; i < 60; i++) {
        await sleep(100);
        expect((await snap()).work).not.toContain("/w/aa");
      }
      expect(errors).toEqual([]);
    });
  },
);
