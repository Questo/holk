// The built Trends page in a real browser, against a fake daemon (issues 257, 258).
// Needs `pnpm build` and HOLK_CHROME, the path of a Chromium. Skips without it.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const chrome = process.env.HOLK_CHROME;

describe.skipIf(!chrome)("trends page", { timeout: 60_000 }, () => {
  const db = { down: false, fail: false, delay: 0, gets: 0 };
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
    (await send("Runtime.evaluate", { expression, returnByValue: true })).result
      .value;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = (req.url ?? "").split("?")[0] ?? "";
      if (url.startsWith("/api/")) {
        if (db.down) return req.socket.destroy();
        db.gets++;
        const row = {
          clientId: null,
          projectId: null,
          input: 1000,
          output: 0,
          cacheWrite: 0,
          cacheRead: 0,
          cost: 1,
          unpricedModels: [],
          activeMs: 60_000,
        };
        const body = db.fail
          ? { error: "nope" }
          : url === "/api/config"
            ? { mascot: true, clients: [], projects: [] }
            : { rows: [row] };
        const status = db.fail ? 500 : 200;
        setTimeout(() => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        }, db.delay);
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
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;

    profile = mkdtempSync(join(tmpdir(), "holk-chrome-"));
    // Nothing of the user's: no home, no keyring, no window, no network.
    browser = spawn(
      chrome as string,
      [
        "--headless=new",
        "--password-store=basic",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--no-first-run",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      { env: { PATH: process.env.PATH, HOME: profile } },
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

  const open = async (page = "trends.html") => {
    await send("Page.navigate", { url: "about:blank" });
    await send("Page.navigate", { url: base + page });
    await sleep(1000);
  };
  const click = async (act: string, wait = 1000) => {
    await run(`document.querySelector('[data-act="${act}"]').click()`);
    await sleep(wait);
  };
  const shown = () =>
    run(`document.dispatchEvent(new Event("visibilitychange"))`);
  const snap = () =>
    run(`({
      status: document.querySelector("#status").textContent,
      banner: document.querySelector("#banner").textContent,
      pressed: document.querySelector('#head [aria-pressed="true"]').textContent,
      stored: (() => { try { return localStorage.getItem("trendsRange"); } catch { return "blocked"; } })(),
    })`);

  it("reads on open, range change and tab shown, and does not poll", async () => {
    await open();
    // config, 30 buckets, client and project for both periods
    expect(db.gets).toBe(35);
    expect(await snap()).toMatchObject({ status: "", pressed: "30 days" });
    await sleep(3000);
    expect(db.gets).toBe(35);
    await shown();
    await sleep(1000);
    expect(db.gets).toBe(70);

    // Panels are stubs, so the measure button and radio are made here.
    await run(`document.querySelector("#figures").innerHTML =
      '<button data-act="measure:tokens"></button><input type="radio" name="bucket" value="3">'`);
    await click("measure:tokens", 300);
    await run(`document.querySelector('[name="bucket"]').click()`);
    await sleep(300);
    expect(db.gets).toBe(70);

    await click("range:weeks");
    // config, 12 buckets, 3 reads of 32 days for each of the four period reads
    expect(db.gets).toBe(95);
    expect(await snap()).toMatchObject({
      pressed: "12 weeks",
      stored: "weeks",
    });
    await open();
    expect((await snap()).pressed).toBe("12 weeks");
    await click("range:days");
    expect(errors).toEqual([]);
  });

  it("drops the old read on a range change", async () => {
    await open();
    db.delay = 150;
    await click("range:weeks", 500);
    const before = db.gets;
    await click("range:days", 0);
    const after = (await snap()).status;
    expect(after).not.toContain("weeks");
    await sleep(7000);
    db.delay = 0;
    // 35 of the new read, at most one of the old one still to arrive.
    expect(db.gets - before).toBeLessThanOrEqual(36);
    expect(await snap()).toMatchObject({ status: "", pressed: "30 days" });
    expect(errors).toEqual([]);
  });

  it("shows errors, the banner and Try again", async () => {
    await open();
    db.down = true;
    await shown();
    await sleep(1000);
    expect(await snap()).toMatchObject({
      status: "",
      banner: expect.stringMatching(/^Cannot reach Holk\. Showing data from /),
    });

    await click("range:weeks");
    expect((await snap()).status).toMatch(/Could not load trends: .*Try again/);
    db.down = false;
    await click("retry");
    expect(await snap()).toMatchObject({ status: "", banner: "" });

    db.fail = true;
    await shown();
    await sleep(1000);
    expect(await snap()).toMatchObject({
      status: "Could not load trends: nopeTry again",
      banner: "",
    });
    db.fail = false;
    await click("retry");
    expect((await snap()).status).toBe("");
    await click("range:days");
    expect(errors).toEqual([]);
  });

  it("has no sideways scroll at 360 px", async () => {
    await send("Emulation.setDeviceMetricsOverride", {
      width: 360,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    for (const page of ["trends.html", "index.html", "clients.html"]) {
      await open(page);
      expect(
        await run("document.documentElement.scrollWidth"),
        page,
      ).toBeLessThanOrEqual(360);
    }
    await send("Emulation.clearDeviceMetricsOverride");
  });

  // Last: the script stays for every later page.
  it("gives 30 days with blocked localStorage", async () => {
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `Object.defineProperty(window, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); } });`,
    });
    errors.length = 0;
    await open();
    expect(await snap()).toMatchObject({ status: "", pressed: "30 days" });
    await click("range:weeks");
    expect(await snap()).toMatchObject({ status: "", pressed: "12 weeks" });
    expect(errors).toEqual([]);
  });
});
