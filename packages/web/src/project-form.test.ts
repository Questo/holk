import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config, Folder, Session } from "./api.js";
import { projectForm as form } from "./project-form.js";
import type { State } from "./screen.js";

const config: Config = {
  mascot: true,
  clients: [
    {
      id: "c1",
      name: "Havneby",
      color: "#2A6DA6",
      ticketRegex: "HAV-\\d+",
      connections: [
        {
          id: "k1",
          provider: "azure-devops",
          organization: "havneby",
          tokenState: "ok",
        },
      ],
    },
    { id: "c2", name: "Kornhuset" },
  ],
  projects: [
    {
      id: "p1",
      clientId: "c1",
      name: "Web shop",
      paths: [{ path: "/work/shop" }],
    },
  ],
};
const app: State = {
  config,
  sessions: [{ path: "/work/berth", branch: "fix/HAV-7" } as Session],
  folders: [],
  foldersError: "",
  online: true,
  picked: null,
  done: "",
};

const known: Folder = {
  path: "/work/berth",
  exists: true,
  remote: {
    host: "dev.azure.com",
    organization: "havneby",
    repo: "port/berth",
  },
};
const unknown: Folder = {
  ...known,
  remote: {
    host: "dev.azure.com",
    organization: "vinter",
    repo: "net/berth",
  },
};

function stub(
  folder: Folder,
  save = () => new Response(null, { status: 204 }),
) {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
    url === "/api/folder" ? Response.json(folder) : save(),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

type S = Parameters<typeof form.view>[0];

async function opened(folder = known): Promise<S> {
  stub(folder);
  const step = await form.open(folder.path, app);
  return step?.state as S;
}

const view = (s: S | undefined, busy = false) => form.view(s as S, busy).text;
const edit = (s: S, fields: Record<string, string>) =>
  Object.entries(fields).reduce((a, [k, v]) => form.edit(a, k, v), s);
const saves = (fetch: ReturnType<typeof stub>) =>
  fetch.mock.calls.filter(([url]) => url === "/api/config");
const details = (s: S) => view(s).match(/<details[^>]*>/)?.[0];

afterEach(() => vi.unstubAllGlobals());

describe("projectForm open", () => {
  it("reads the folder and shows the fields", async () => {
    const fetch = stub(known);
    const step = await form.open("/work/berth", app);
    expect(fetch).toHaveBeenCalledWith(
      "/api/folder",
      expect.objectContaining({ body: '{"path":"/work/berth"}' }),
    );
    const out = view(step?.state);
    for (const words of [
      ">Add project</h1>",
      "Project name",
      "Client",
      "Choose a client",
      '<option value="c1" selected>Havneby',
      '<option value="c2">Kornhuset',
      '<option value="new">New client',
      "Folder",
      "Pull requests from",
      "AI use only",
      '<option value="k1" selected>havneby',
      "Repository",
      'value="port/berth"',
    ])
      expect(out).toContain(words);
    const say = form.say(step?.state as S);
    expect(say.words).toContain("That's Havneby");
    expect(say.color).toBe("#2A6DA6");
  });

  it("has no repository field without a connection", async () => {
    const s = edit(await opened(), { "paths.0.connectionId": "" });
    expect(view(s)).toContain("Pull requests from");
    expect(view(s)).not.toContain("Repository");
  });

  it("keeps color, pattern and minutes in a closed disclosure", async () => {
    const s = await opened();
    const out = view(s);
    expect(details(s)).toBe("<details>");
    const inside = out.slice(out.indexOf("<details"));
    expect(inside).toContain("<summary>Color, tickets and timing</summary>");
    expect(inside.indexOf("Same as client")).toBeGreaterThan(0);
    expect(inside.indexOf("Same as client")).toBeLessThan(
      inside.indexOf("#B23A2B"),
    );
    expect(inside).toContain("Ticket pattern");
    expect(inside).toContain('id="project-preview">fix/HAV-7 <b>HAV-7</b>');
    expect(inside).toContain("Check pull requests every (minutes)");
    const live = form.live(edit(s, { ticketRegex: "fix" }));
    expect(live["project-preview"]?.text).toContain("<b>fix</b>");
  });

  it.each([
    ["ticketRegex", "("],
    ["pollMinutes", "0"],
  ])("opens the disclosure when %s is invalid", async (field, value) => {
    const step = await form.submit(edit(await opened(), { [field]: value }));
    expect(details(step.state)).toBe("<details open>");
    expect(step.focus).toBe(field);
  });
});

describe("projectForm new client", () => {
  it("shows the client fields and keeps the token out of all output", async () => {
    let s = await opened(unknown);
    expect(view(s)).toContain("Client name");
    expect(view(s)).toContain("Access token");
    const id = view(s).match(/client\.connections\.([^.]+)\.token/)?.[1];
    s = edit(s, { [`client.connections.${id}.token`]: "s3cr3t" });
    s = form.act(s, "add-path").state;
    const output = [view(s), view(s, true), form.say(s), form.live(s)];
    expect(JSON.stringify(output)).not.toContain("s3cr3t");
    s = form.act(s, "remove:1").state;
    const fetch = stub(unknown);
    await form.submit(s);
    expect(saves(fetch)[0]?.[1]?.body).toContain('"token":"s3cr3t"');
  });

  it("adds an organization and focuses it", async () => {
    const step = form.act(await opened(unknown), "add-connection");
    expect(step.focus ?? "").toMatch(/^client\.connections\..+\.organization$/);
    expect(view(step.state)).toContain(`name="${step.focus}"`);
  });

  it("asks for the organization of a chosen new connection", async () => {
    let s = await opened({ ...known, remote: null });
    s = edit(s, { clientId: "new", "client.name": "Ny" });
    const id = view(s).match(/client\.connections\.([^.]+)\.token/)?.[1];
    s = edit(s, {
      "paths.0.connectionId": `${id}`,
      "paths.0.repo": "a/b",
    });
    const fetch = stub(known);
    const step = await form.submit(s);
    expect(step.focus).toBe(`client.connections.${id}.organization`);
    expect(saves(fetch)).toHaveLength(0);
  });
});

describe("projectForm folders", () => {
  it("adds a row and focuses its field", async () => {
    const step = form.act(await opened(), "add-path");
    expect(step.focus).toBe("paths.1.path");
    expect(view(step.state)).toContain('name="paths.1.path"');
  });

  it("removes a row and focuses the add button", async () => {
    const step = form.act(await opened(), "remove:0");
    expect(step.focus).toBe("add-path");
    const out = view(step.state);
    expect(out).not.toContain("paths.0.path");
    expect(out).toContain('name="add-path" data-act="add-path"');
  });
});

describe("projectForm client change", () => {
  const RESET =
    "Pull request source was reset. Choose it again for each folder.";

  it("resets a connection the new client lacks", async () => {
    const s = edit(await opened(), { clientId: "c2" });
    expect(view(s)).toContain(RESET);
    expect(view(s)).not.toContain("Repository");
  });

  it("says nothing when no connection was lost", async () => {
    const s = edit(await opened(), {
      "paths.0.connectionId": "",
      clientId: "c2",
    });
    expect(view(s)).toContain('<option value="c2" selected>');
    expect(view(s)).not.toContain(RESET);
  });
});

describe("projectForm submit", () => {
  it("is busy with another button text", async () => {
    const s = await opened();
    expect(view(s)).toContain('class="button strong">Add project</button>');
    expect(view(s, true)).toContain(
      'class="button strong" disabled>Saving...</button>',
    );
  });

  it("sends one save and is done", async () => {
    const s = await opened();
    const fetch = stub(known);
    const step = await form.submit(s);
    expect(saves(fetch)).toHaveLength(1);
    const body = JSON.parse(`${saves(fetch)[0]?.[1]?.body}`);
    expect(body.project).toMatchObject({ name: "berth", clientId: "c1" });
    expect(step.done).toEqual({
      message:
        "Done. berth belongs to Havneby. I'll check its pull requests every 2 minutes.",
      rowKey: `project:${body.project.id}`,
    });
  });

  it("says that it counts AI use without a connection", async () => {
    const s = edit(await opened(), { "paths.0.connectionId": "" });
    stub(known);
    const step = await form.submit(s);
    expect(step.done?.message).toBe(
      "Done. berth belongs to Havneby. I'll count your AI use there.",
    );
  });

  it.each([
    [{ name: " ", pollMinutes: "0" }, "name"],
    [{ ticketRegex: "(", pollMinutes: "0" }, "ticketRegex"],
    [{ clientId: "" }, "clientId"],
    [{ "paths.0.repo": "x" }, "paths.0.repo"],
  ])("sends nothing for %j", async (fields, focus) => {
    const s = edit(await opened(), fields);
    const fetch = stub(known);
    const step = await form.submit(s);
    expect(step.focus).toBe(focus);
    expect(view(step.state)).toMatch(
      new RegExp(`name="${focus}"[^>]*aria-invalid="true"`),
    );
    expect(saves(fetch)).toHaveLength(0);
  });

  it("focuses the add button when there is no folder", async () => {
    const step = await form.submit(form.act(await opened(), "remove:0").state);
    expect(step.focus).toBe("add-path");
    expect(view(step.state)).toContain("Add a folder.");
  });

  it.each([400, 409, 503, 0])("keeps the input after %i", async (status) => {
    const s = edit(await opened(), { name: "Berth planner" });
    stub(known, () => {
      if (!status) throw new TypeError("No <daemon>");
      return Response.json({ error: "No <daemon>" }, { status });
    });
    const step = await form.submit(s);
    expect(step.done).toBeUndefined();
    const out = view(step.state);
    expect(out).toContain('value="Berth planner"');
    expect(out).toContain(
      'role="alert">Could not save: No &#60;daemon&#62;</p>',
    );
    expect(out.indexOf('role="alert"')).toBeLessThan(
      out.indexOf('class="buttons"'),
    );
  });
});

describe("projectForm without a form to show", () => {
  const CANCEL = '<a class="link" href="#">Cancel</a>';

  it.each([
    [
      { ...known, exists: false, path: "/gone" },
      "I can&#39;t find that folder.",
    ],
    [{ ...known, path: "/work/shop" }, "Web shop already has this folder."],
  ])("gives a message and a link", async (folder, message) => {
    const s = await opened(folder);
    expect(view(s)).toContain(message);
    expect(view(s)).toContain(CANCEL);
    expect(view(s)).not.toContain("<input");
  });

  it("shows the daemon error", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ error: "Bad path" }, { status: 400 }),
    );
    const step = await form.open("x", app);
    expect(view(step?.state)).toContain("Bad path");
    expect(view(step?.state)).toContain(CANCEL);
  });

  it("links Cancel to the list in the form too", async () => {
    expect(view(await opened())).toContain(CANCEL);
  });
});
