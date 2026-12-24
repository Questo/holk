import { afterEach, describe, expect, it, vi } from "vitest";
import { folderStep } from "./folder-step.js";
import type { State } from "./screen.js";

const state: State = {
  config: {
    mascot: true,
    clients: [],
    projects: [
      {
        id: "p1",
        clientId: "c1",
        name: "Web shop",
        paths: [{ path: "/work/shop" }],
      },
    ],
  },
  sessions: [],
  folders: [{ path: '/tmp/"loose"', branch: null, lastTime: 1 }],
  foldersError: "",
  online: true,
  picked: null,
  done: "",
};

async function opened() {
  const step = await folderStep.open("", state);
  if (!step) throw new Error("no step");
  return step.state;
}

function reply(body: object, status = 200) {
  const fetch = vi.fn(async () => Response.json(body, { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

async function submit(typed: string) {
  const s = folderStep.edit(await opened(), "path", typed);
  return folderStep.submit(s);
}

afterEach(() => vi.unstubAllGlobals());

describe("folderStep submit", () => {
  it("goes to the project form for a folder that exists", async () => {
    const fetch = reply({ path: "/work/my app#1", exists: true, remote: null });
    const step = await submit(" ~/work/my app#1/src ");
    expect(step.go).toBe("#project=%2Fwork%2Fmy%20app%231");
    expect(fetch).toHaveBeenCalledWith(
      "/api/folder",
      expect.objectContaining({ body: '{"path":"~/work/my app#1/src"}' }),
    );
  });

  it("goes there for a gone folder that is in the loose list", async () => {
    reply({ path: '/tmp/"loose"', exists: false, remote: null });
    expect((await submit('/tmp/"loose"')).go).toBe(
      "#project=%2Ftmp%2F%22loose%22",
    );
  });

  it.each([
    ["/nope", false, "I can&#39;t find that folder."],
    ["/work/shop", true, "Web shop already has this folder."],
  ])("rejects %s", async (path, exists, message) => {
    reply({ path, exists, remote: null });
    const step = await submit(path);
    expect(step.go).toBeUndefined();
    expect(step.focus).toBe("path");
    const out = folderStep.view(step.state, false).text;
    expect(out).toContain(`id="path-error">${message}</p>`);
    expect(out).toContain('aria-invalid="true" aria-describedby="path-error"');
    expect(out).toContain(`value="${path}"`);
  });

  it("sends nothing for empty input", async () => {
    const fetch = reply({});
    const step = await submit("  ");
    expect(folderStep.view(step.state, false).text).toContain("Add a folder.");
    expect(step.focus).toBe("path");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows a daemon error and keeps the text", async () => {
    reply({ error: "Bad path" }, 400);
    const pending = submit("rel/dir");
    await expect(pending).resolves.toMatchObject({ focus: "path" });
    const step = await pending;
    const out = folderStep.view(step.state, false).text;
    expect(out).toContain('id="path-error">Bad path</p>');
    expect(out).toContain('value="rel/dir"');
  });
});

describe("folderStep view", () => {
  it("shows the field, the suggestions and the buttons", async () => {
    const step = await folderStep.open("", state);
    expect(step?.focus).toBe("path");
    const s = await opened();
    const out = folderStep.view(s, false).text;
    expect(out).toContain(">Add project</h1>");
    expect(out).toContain("<label>Folder<input");
    expect(out).toContain('name="path"');
    expect(out).toContain('list="loose-folders"');
    expect(out).toContain('placeholder="/home/you/work/project"');
    expect(out).toContain('<option value="/tmp/&#34;loose&#34;">');
    expect(out).toContain(">Read folder</button>");
    expect(out).toContain('data-act="cancel">Cancel</button>');
    expect(folderStep.act(s, "cancel").go).toBe("");
  });

  it("disables the button while busy", async () => {
    const s = await opened();
    expect(folderStep.view(s, true).text).toContain(
      'class="button strong" disabled>Reading...</button>',
    );
    expect(folderStep.view(s, false).text).not.toContain("disabled");
  });

  it("says what the step is for", async () => {
    expect(folderStep.say(await opened()).words).toBe(
      "Which folder is it? I'll read the rest from its git remote.",
    );
  });
});
