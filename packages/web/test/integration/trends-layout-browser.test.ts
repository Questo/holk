// The trends panels laid out in a real browser (issues 259-263).
// Needs HOLK_CHROME, the path of a Chromium. Skips without it.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activeView } from "../../src/trends-active.js";
import { chartView, readoutView } from "../../src/trends-chart.js";
import { figuresView } from "../../src/trends-figures.js";
import { trends } from "../../src/trends-fixture.js";
import { numbersView } from "../../src/trends-numbers.js";
import { projectsView } from "../../src/trends-projects.js";

const chrome = process.env.HOLK_CHROME;

describe.skipIf(!chrome)("trends layout", { timeout: 40_000 }, () => {
  let server: Server;
  let browser: ChildProcess;
  let ws: WebSocket;
  let profile: string;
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
  const width = async (w: number) => {
    await send("Emulation.setDeviceMetricsOverride", {
      width: w,
      height: 2000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const shots = process.env.HOLK_SHOTS;
    if (shots) {
      const { data } = await send("Page.captureScreenshot");
      writeFileSync(join(shots, `trends-${w}.png`), data, "base64");
    }
  };
  /** Left, top and width of the first match. */
  const box = (selector: string): Promise<[number, number, number]> =>
    run(
      `(({x,y,width})=>[x,y,width])(document.querySelector('${selector}').getBoundingClientRect())`,
    );

  beforeAll(async () => {
    const view = { trends, measure: "cost" as const, picked: 29 };
    const panels = [
      figuresView,
      chartView,
      readoutView,
      activeView,
      projectsView,
      numbersView,
    ]
      .map((panel) => panel(view).text)
      .join("");
    const css = ["base", "figures", "chart", "active", "projects", "numbers"]
      .map((name) =>
        readFileSync(
          new URL(
            `../../static/${name === "base" ? name : `trends-${name}`}.css`,
            import.meta.url,
          ),
          "utf8",
        ),
      )
      .join("\n");
    server = createServer((_, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(
        `<!doctype html><meta name="viewport" content="width=device-width"><style>${css}</style><body><header class="top"></header><main>${panels}</main>`,
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };

    profile = mkdtempSync(join(tmpdir(), "holk-trends-"));
    browser = spawn(chrome as string, [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ]);
    // Read from stderr: a sandboxed browser has its own profile folder.
    const debug = await new Promise<string>((resolve) => {
      let log = "";
      browser.stderr?.on("data", (chunk) => {
        log += chunk;
        const found = log.match(/ws:\/\/127\.0\.0\.1:(\d+)/);
        if (found) resolve(found[1] as string);
      });
    });
    const targets = (await (
      await fetch(`http://127.0.0.1:${debug}/json/list`)
    ).json()) as { type: string; webSocketDebuggerUrl: string }[];
    ws = new WebSocket(
      targets.find((t) => t.type === "page")?.webSocketDebuggerUrl as string,
    );
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(String(data));
      waiting.get(message.id)?.(message.result);
    };
    await new Promise((r) => {
      ws.onopen = r;
    });
    // Without it, headless has no focused page and no `:focus-visible`.
    await send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    while (!(await run(`!!document.querySelector(".numbers")`)))
      await new Promise((r) => setTimeout(r, 100));
    // What `setPaint` of dom.ts does.
    await run(
      `document.querySelectorAll("[data-paint]").forEach(e=>e.style.setProperty("--paint",e.dataset.paint));document.querySelector("details").open=true`,
    );
  }, 40_000);

  afterAll(async () => {
    if (ws?.readyState === WebSocket.OPEN) void send("Browser.close");
    await new Promise((r) => setTimeout(r, 500));
    browser?.kill();
    server?.close();
    rmSync(profile, { recursive: true, force: true });
  });

  it.each([360, 860, 1200])("has no sideways scroll at %i px", async (w) => {
    await width(w);
    // The vertical scrollbar takes part of `w`.
    expect(
      await run(
        "document.documentElement.scrollWidth - document.documentElement.clientWidth",
      ),
    ).toBe(0);
  });

  it("fits 30 columns at 360 px", async () => {
    await width(360);
    const columns: [number, number][] = await run(
      `[...document.querySelectorAll(".columns label")].map(e=>[e.getBoundingClientRect().width,e.getBoundingClientRect().right])`,
    );
    expect(columns).toHaveLength(30);
    for (const [w, right] of columns) {
      expect(w).toBeGreaterThan(3);
      expect(right).toBeLessThanOrEqual(360);
    }
  });

  it("paints columns and marks only the picked one", async () => {
    expect(
      await run(
        `getComputedStyle(document.querySelector(".columns rect")).fill`,
      ),
    ).toBe("rgb(178, 58, 43)");
    expect(
      await run(
        `[...document.querySelectorAll(".columns input")].filter(e=>getComputedStyle(e.nextElementSibling).outlineStyle!=="none").map(e=>e.value+" "+getComputedStyle(e.nextElementSibling).outlineWidth)`,
      ),
    ).toEqual(["29 2px"]);
    expect(
      await run(
        `(e=>(e.focus({focusVisible:true}),getComputedStyle(e.nextElementSibling).outlineWidth))(document.querySelector(".columns input:checked"))`,
      ),
    ).toBe("3px");
  });

  it.each([860, 360])("takes two lines a project row at %i px", async (w) => {
    await width(w);
    const lines: number[] = await run(
      `[...document.querySelectorAll(".projects tbody tr")].map(tr=>new Set([...tr.children].map(e=>e.offsetTop)).size)`,
    );
    expect(lines).toEqual([2, 2, 2]);
  });

  it("stacks the figures and moves the totals at 860 px", async () => {
    const first = ".figures > div:first-child";
    const second = ".figures > div:nth-child(2)";
    await width(1200);
    expect((await box(second))[1]).toBe((await box(first))[1]);
    expect((await box(".active .now"))[0]).toBeGreaterThan(
      (await box(".active .name"))[0],
    );
    expect((await box(".projects td[data-label]"))[1]).toBe(
      (await box(".projects .project"))[1],
    );

    await width(860);
    expect((await box(second))[1]).toBeGreaterThan((await box(first))[1]);
    expect((await box(".active .now"))[0]).toBe(
      (await box(".active .name"))[0],
    );
    expect((await box(".active .now"))[1]).toBeGreaterThan(
      (await box(".active .name"))[1],
    );
  });

  it("scrolls a wide numbers table inside the disclosure", async () => {
    await width(360);
    expect(
      await run(
        `(e=>e.scrollWidth>e.clientWidth)(document.querySelector(".numbers .scroll"))`,
      ),
    ).toBe(true);
  });
});
