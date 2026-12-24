import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config, Folder, Session } from "./api.js";
import { editForm, projectForm as form } from "./project-form.js";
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

describe("editForm", () => {
  const meter = {
    id: "p9",
    clientId: "c1",
    name: "Meter",
    color: "#123456",
    ticketRegex: "MET-\\d+",
    paths: [
      { path: "/work/meter", connectionId: "k1", repo: "net/meter" },
      { path: "/work/api", connectionId: "gone", repo: "net/api" },
    ],
  };
  const editApp: State = {
    ...app,
    config: { ...config, projects: [...config.projects, meter] },
  };
  const WARNING =
    "Past sessions in removed folders will no longer count for Meter.";

  async function editing(): Promise<S> {
    const step = await editForm.open("p9", editApp);
    return step?.state as S;
  }
  const saved = async (s: S) => {
    const fetch = stub(known);
    const step = await editForm.submit(s);
    expect(saves(fetch)).toHaveLength(1);
    return { step, body: JSON.parse(`${saves(fetch)[0]?.[1]?.body}`) };
  };

  it("fills the form from the saved project", async () => {
    const s = await editing();
    const out = view(s);
    for (const words of [
      ">Edit Meter</h1>",
      'aria-label="Edit Meter"',
      'value="Meter"',
      '<option value="c1" selected>Havneby',
      'value="/work/meter"',
      'value="/work/api"',
      'value="net/meter"',
      'value="#123456" checked',
      "<span>Current color</span>",
      'value="MET-\\d+"',
      'name="pollMinutes" value="2"',
      'class="button strong">Save</button>',
    ])
      expect(out).toContain(words);
    expect(details(s)).toBe("<details open>");
    expect(out).not.toContain('value="net/api"');
    expect(out).not.toContain(WARNING);
    expect(editForm.say(s)).toMatchObject({
      words: "You're changing Meter. Changes here count for old sessions too.",
      color: "#123456",
    });
    expect(view(edit(s, { color: "#B23A2B" }))).toContain("Current color");
  });

  it("checks a known color written in another case", async () => {
    const step = await editForm.open("p9", {
      ...editApp,
      config: { ...config, projects: [{ ...meter, color: "#2a6da6" }] },
    });
    const out = view(step?.state);
    expect(out).toContain('value="#2a6da6" checked');
    expect(out).not.toContain("Current color");
  });

  it("saves the same project and keeps what was not changed", async () => {
    const { step, body } = await saved(await editing());
    expect(body).toEqual({
      project: {
        ...meter,
        pollSeconds: 120,
        paths: [meter.paths[0], { path: "/work/api" }],
      },
    });
    expect(step.done).toEqual({
      message: "Saved. Meter is up to date.",
      rowKey: "project:p9",
    });
  });

  it("sends a client only for a new client", async () => {
    const s = edit(await editing(), {
      clientId: "new",
      "client.name": "Ny",
      "paths.0.connectionId": "",
    });
    const { body } = await saved(s);
    expect(body.client.name).toBe("Ny");
    expect(body.project.clientId).toBe(body.client.id);
  });

  it("warns about a removed or changed folder", async () => {
    const s = await editing();
    expect(view(editForm.act(s, "remove:1").state)).toContain(WARNING);
    const typed = edit(s, { "paths.0.path": "/work/other" });
    expect(editForm.live(typed)["project-removed"]?.text).toBe(WARNING);
    const slash = edit(s, { "paths.0.path": "/work/meter/" });
    expect(editForm.live(slash)["project-removed"]?.text).toBe("");
  });

  it("saves with no folders", async () => {
    let s = await editing();
    s = editForm.act(s, "remove:1").state;
    s = editForm.act(s, "remove:0").state;
    const { body } = await saved(s);
    expect(body.project.paths).toEqual([]);
  });

  it.each([400, 409, 503, 0])("keeps the input after %i", async (status) => {
    const s = edit(await editing(), { name: "Meters" });
    stub(known, () => {
      if (!status) throw new TypeError("No daemon");
      return Response.json({ error: "No daemon" }, { status });
    });
    const step = await editForm.submit(s);
    expect(step.done).toBeUndefined();
    const out = view(step.state);
    expect(out).toContain('value="Meters"');
    expect(out).toContain("Could not save: No daemon");
  });

  it("shows the list for an unknown id", async () => {
    expect(await editForm.open("nope", editApp)).toBeNull();
  });
});

describe("editForm delete", () => {
  const HINT = "To delete this project, remove its folders and save.";

  async function editing(paths: { path: string }[] = []): Promise<S> {
    const project = { id: "p9", clientId: "c1", name: "Meter", paths };
    const step = await editForm.open("p9", {
      ...app,
      config: { ...config, projects: [project] },
    });
    return step?.state as S;
  }
  const asked = async () => {
    const { confirm } = editForm.act(await editing(), "delete");
    if (!confirm) throw new Error("no confirm");
    return confirm;
  };

  it("offers delete only for a saved project without folders", async () => {
    const out = view(await editing());
    expect(out).toContain('name="delete" data-act="delete">Delete project<');
    expect(out).not.toContain(HINT);
    const full = view(await editing([{ path: "/work/meter" }]));
    expect(full).toContain(HINT);
    expect(full).not.toContain("Delete project");
    // The saved folders count, not the unsaved rows.
    const removed = editForm.act(
      await editing([{ path: "/work/meter" }]),
      "remove:0",
    ).state;
    expect(view(removed)).toContain(HINT);
    const added = view(await opened());
    expect(added).not.toContain(HINT);
    expect(added).not.toContain("Delete project");
  });

  it("asks first and sends nothing until confirmed", async () => {
    const s = await editing();
    const fetch = stub(known);
    const step = editForm.act(s, "delete");
    expect(step.confirm?.ask).toBe("Delete Meter? This cannot be undone.");
    expect(step.state).toBe(s);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is disabled with another text while deleting", async () => {
    const out = view((await asked()).busy, true);
    expect(out).toContain('data-act="delete" disabled>Deleting...<');
    expect(out).toContain('class="button strong" disabled>Save</button>');
  });

  it("deletes and names the client row", async () => {
    const confirm = await asked();
    const fetch = stub(known);
    const step = await confirm.run();
    expect(fetch.mock.calls).toEqual([
      ["/api/delete", expect.objectContaining({ body: '{"projectId":"p9"}' })],
    ]);
    expect(step.done).toEqual({
      message: "Done. Meter is deleted.",
      rowKey: "client:c1",
    });
  });

  it.each([409, 0])("keeps the form after %i", async (status) => {
    const confirm = await asked();
    stub(known, () => {
      throw new Error("unused");
    });
    vi.stubGlobal("fetch", async () => {
      if (!status) throw new TypeError("No <daemon>");
      return Response.json({ error: "No <daemon>" }, { status });
    });
    const step = await confirm.run();
    expect(step.done).toBeUndefined();
    expect(step.focus).toBe("delete");
    const out = view(step.state);
    expect(out).toContain('value="Meter"');
    expect(out).toContain(
      'role="alert">Could not delete: No &#60;daemon&#62;</p>',
    );
    expect(out).toContain('data-act="delete">Delete project<');
  });

  it("never deletes on Enter, which saves", async () => {
    const s = await editing([]);
    // Enter presses the first submit button, so delete must not be one.
    expect(view(s)).toMatch(/<button type="button"[^>]*data-act="delete"/);
    const fetch = stub(known);
    await editForm.submit(
      edit(editForm.act(s, "add-path").state, {
        "paths.0.path": "/work/meter",
      }),
    );
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/config"]);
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
