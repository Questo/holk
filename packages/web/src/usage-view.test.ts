import { describe, expect, it } from "vitest";
import type { Config } from "./api.js";
import {
  assignList,
  type Dash,
  type UsageNode,
  type UsageTree,
} from "./dashboard-model.js";
import { ignoreButton } from "./html.js";
import { usageView } from "./usage-view.js";

const tree = (more: Partial<UsageTree> = {}): UsageTree => ({
  tokens: 52_000_000,
  cost: 58.2,
  unpricedModels: [],
  clients: [],
  directories: [],
  ...more,
});

const view = (more: Partial<Dash> = {}): string =>
  usageView({
    config: null,
    usage: tree(),
    usageError: "",
    days: 7,
    online: true,
    ...more,
  } as Dash).text;

const node = (
  key: string,
  label: string,
  children: UsageNode[] = [],
): UsageNode => ({
  key,
  label,
  color: "",
  input: 1000,
  output: 20,
  cacheWrite: 3,
  cacheRead: 4,
  cost: 1,
  unpricedModels: [],
  activeMs: 3_900_000,
  children,
});

const config: Config = {
  mascot: true,
  clients: [{ id: "a", name: "Acme" }],
  projects: [{ id: "p", clientId: "a", name: "Shop" }],
};

describe("usageView", () => {
  it("shows the title, the range buttons and the total", () => {
    const out = view({ usage: tree({ clients: [node("a", "Acme")] }) });
    expect(out).toContain("<h2>Usage</h2>");
    expect(out).toContain('data-act="days:1" aria-pressed="false">Today<');
    expect(out).toContain('data-act="days:7" aria-pressed="true">7 days<');
    expect(out).toContain('data-act="days:30" aria-pressed="false">30 days<');
    expect(out).toContain("$58.20");
    expect(out).toContain("estimated, 52.0M tokens");
  });

  it("opens client, project and ticket with time, cost and token counts", () => {
    const out = view({
      usage: tree({
        clients: [
          node("c", "Acme", [node("c/p", "Shop", [node("c/p/1", "AB-1")])]),
        ],
      }),
    });
    expect(out).toMatch(/Acme.*Shop.*AB-1/s);
    expect(out).toContain(
      'data-key="[&#34;c&#34;,&#34;c/p&#34;,&#34;c/p/1&#34;]"',
    );
    expect(out).toContain(
      '<span class="label">AB-1</span><span class="num soft">1 h 5 min</span><span class="num">$1.00</span></summary><p class="counts">1.0k in, 20 out, 3 cache write, 4 cache read</p></details>',
    );
  });

  it("opens the last Unassigned row into its directories", () => {
    const out = view({
      config,
      usage: tree({
        clients: [
          node("a", "Unassigned"),
          node("", "Unassigned", [node("", "Inner project")]),
        ],
        directories: [
          { path: "/x", tokens: 1500, cost: 2, unpricedModels: [] },
        ],
      }),
    });
    const [assigned, unassigned] = out.split(
      '<details data-key="[&#34;&#34;]">',
    );
    expect(assigned).not.toContain("/x");
    expect(out).not.toContain("Inner project");
    expect(unassigned).toContain(
      `<span class="label">/x</span><span class="num soft">1.5k tokens</span><span class="num">$2.00</span></p>${assignList(config, "/x").text}${ignoreButton("/x", true).text}</details>`,
    );
  });

  const loose = tree({
    clients: [node("", "Unassigned")],
    directories: [{ path: "/x", tokens: 1, cost: 1, unpricedModels: [] }],
  });

  it("keeps Ignore beside the first-project link", () => {
    const empty = { ...config, projects: [] };
    expect(view({ config: empty, usage: loose })).toContain(
      `Add your first project</a>${ignoreButton("/x", true).text}`,
    );
  });

  it("disables Ignore while offline", () => {
    expect(view({ config, usage: loose, online: false })).toContain(
      'data-act="ignore:/x" disabled>',
    );
  });

  it("marks unpriced costs and lists the models", () => {
    const unpriced = { ...node("a", "Acme"), unpricedModels: ["m1"] };
    const out = view({
      usage: tree({
        unpricedModels: ["m1", "m2"],
        clients: [unpriced, { ...node("b", "Bolt"), cost: null }],
      }),
    });
    expect(out).toContain('<p class="sum">$58.20+</p>');
    expect(out).toContain('<span class="num">$1.00+</span>');
    expect(out).toContain('<span class="num">no price</span>');
    expect(out).toContain(
      '<p class="soft note">+ No price for m1, m2. Their tokens are not in the cost.</p>',
    );
  });

  it("takes null costs and directories without an Unassigned row", () => {
    const out = view({
      usage: tree({
        cost: null,
        clients: [{ ...node("a", "Acme"), cost: null }],
        directories: [
          { path: "/hook", tokens: 0, cost: null, unpricedModels: [] },
        ],
      }),
    });
    expect(out).toContain('<p class="sum">no price</p>');
    expect(out).toContain('<span class="num">no price</span>');
    expect(out).not.toContain("/hook");
  });

  it("says when the range is empty, loading or failed, and escapes text", () => {
    const empty = view({ usage: tree({ cost: 0, tokens: 0 }) });
    expect(empty).toContain('data-act="days:30"');
    expect(empty).toContain('<p class="soft">No usage in this period.</p>');
    expect(empty).not.toContain("estimated");

    const loading = view({ usage: null });
    expect(loading).toContain(
      '<ul class="blank" aria-hidden="true"><li></li><li></li><li></li></ul>',
    );

    const failed = view({ usageError: "<boom>" });
    expect(failed).toContain('data-act="days:30"');
    expect(failed).toContain("Could not load usage: &#60;boom&#62;");
    expect(failed).not.toContain("$58.20");

    const names = view({
      usage: tree({
        clients: [node('"k', "<b>"), node("", "Unassigned")],
        directories: [{ path: "<p>", tokens: 1, cost: 1, unpricedModels: [] }],
      }),
    });
    expect(names).toContain('data-key="[&#34;\\&#34;k&#34;]"');
    expect(names).toContain('<span class="label">&#60;b&#62;</span>');
    expect(names).toContain('<span class="label">&#60;p&#62;</span>');
  });
});
