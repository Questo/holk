import { afterEach, describe, expect, it, vi } from "vitest";
import { clientForm } from "./client-form.js";
import type { State } from "./screen.js";

const state: State = {
  config: {
    mascot: true,
    clients: [
      {
        id: "k",
        name: "Havneby",
        color: "#2A6DA6",
        ticketRegex: "HAV-\\d+",
        connections: [
          {
            id: "c1",
            provider: "azure-devops",
            organization: "havneby",
            tokenState: "ok",
          },
        ],
      },
    ],
    projects: [],
  },
  sessions: [],
  folders: [],
  foldersError: "",
  online: true,
  picked: null,
  done: "",
};

async function opened(arg = "k") {
  const step = await clientForm.open(arg, state);
  expect(step).not.toBeNull();
  return step as NonNullable<typeof step>;
}

afterEach(() => vi.unstubAllGlobals());

describe("clientForm open", () => {
  it("shows the title, the client fields and the buttons", async () => {
    const { state: s } = await opened();
    const out = clientForm.view(s, false).text;
    expect(out).toContain(">Edit Havneby</h1>");
    expect(out).toContain('name="client.name" value="Havneby"');
    expect(out).toContain('name="client.connections.c1.token"');
    expect(out).toContain('<button type="submit" class="button strong">Save<');
    expect(out).toContain('<a class="link" href="#">Cancel</a>');
  });

  it("focuses the token field of the connection in the route", async () => {
    const step = await opened("k:c1");
    expect(step.focus).toBe("client.connections.c1.token");
    expect(clientForm.say(step.state)).toMatchObject({
      words:
        "Paste a new token for Havneby. It goes straight to your system keyring.",
      pose: "tilt",
      color: "#2A6DA6",
    });
  });

  it.each(["k", "k:gone"])("says what changes for %s", async (arg) => {
    const step = await opened(arg);
    expect(step.focus).toBeUndefined();
    expect(clientForm.say(step.state).words).toBe(
      "You're changing Havneby. Changes here count for old sessions too.",
    );
  });
});

function reply(body: object | null, status = 204) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    body ? Response.json(body, { status }) : new Response(null, { status }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const sent = (fetch: ReturnType<typeof reply>) =>
  JSON.parse(fetch.mock.calls[0]?.[1]?.body as string);

/** Opens the form and types into it. */
async function typed(...edits: [string, string][]) {
  const { state: s } = await opened();
  return edits.reduce((s, [name, value]) => clientForm.edit(s, name, value), s);
}

const TOKEN = "client.connections.c1.token";

describe("clientForm submit", () => {
  it("sends the whole client and is done", async () => {
    const fetch = reply(null);
    const s = await typed(["client.name", "Port"], [TOKEN, "s3cr3t"]);
    const step = await clientForm.submit(s);
    expect(step.done).toEqual({
      message: "Saved. Port is up to date.",
      rowKey: "client:k",
    });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/config");
    expect(sent(fetch)).toMatchObject({
      client: {
        id: "k",
        name: "Port",
        color: "#2A6DA6",
        ticketRegex: "HAV-\\d+",
        connections: [{ id: "c1", organization: "havneby", token: "s3cr3t" }],
      },
    });
    expect(clientForm.view(s, true).text).toContain(
      'class="button strong" disabled>Saving...</button>',
    );
    expect(clientForm.view(s, false).text).not.toContain("s3cr3t");
  });

  it("sends no token for an empty field", async () => {
    const fetch = reply(null);
    await clientForm.submit(await typed([TOKEN, "x"], [TOKEN, ""]));
    expect(sent(fetch).client.connections).toStrictEqual([
      { id: "c1", provider: "azure-devops", organization: "havneby" },
    ]);
  });

  it.each([
    [503, "Keyring not available"],
    [409, "Config file is invalid"],
  ])("keeps all input after a %d", async (status, error) => {
    reply({ error }, status);
    const s = await typed(["client.name", "Port"], [TOKEN, "s3cr3t"]);
    const pending = clientForm.submit(s);
    await expect(pending).resolves.toBeDefined();
    const step = await pending;
    expect(step.done).toBeUndefined();
    expect(step.state.client).toEqual(s.client);
    const out = clientForm.view(step.state, false).text;
    expect(out).toContain(`role="alert">Could not save: ${error}</p>`);
    expect(out).toContain('value="Port"');
    expect(out).not.toContain("s3cr3t");
  });

  it("sends nothing for an invalid field, and focuses it", async () => {
    const fetch = reply(null);
    const s = await typed(["client.name", " "], ["client.ticketRegex", "("]);
    const step = await clientForm.submit(s);
    expect(fetch).not.toHaveBeenCalled();
    expect(step.focus).toBe("client.name");
    const out = clientForm.view(step.state, false).text;
    expect(out).toContain('id="client.name-error">Enter a name.</p>');
    expect(out).toContain("This pattern is not valid.</p>");
  });
});

describe("clientForm act", () => {
  it("adds another organization and focuses it", async () => {
    const step = clientForm.act(await typed(), "add-connection");
    expect(step.focus).toMatch(/^client\.connections\..+\.organization$/);
    expect(clientForm.view(step.state, false).text).toContain(
      `name="${step.focus}"`,
    );
  });
});

describe("clientForm delete", () => {
  const HINT = "To delete this client, delete its projects first.";
  const conn = (organization: string) => ({
    id: organization,
    provider: "azure-devops" as const,
    organization,
  });

  async function editing(
    organizations = ["havneby", "port-shared"],
    projects: State["config"]["projects"] = [],
  ) {
    const client = {
      id: "k",
      name: "Havneby",
      connections: organizations.map(conn),
    };
    const step = await clientForm.open("k", {
      ...state,
      config: { ...state.config, clients: [client], projects },
    });
    return (step as NonNullable<typeof step>).state;
  }
  async function asked() {
    const { confirm } = clientForm.act(await editing(), "delete");
    if (!confirm) throw new Error("no confirm");
    return confirm;
  }

  it("offers delete only for a client without projects", async () => {
    const out = clientForm.view(await editing(), false).text;
    expect(out).toContain('name="delete" data-act="delete">Delete client<');
    expect(out).not.toContain(HINT);
    const project = { id: "p", clientId: "k", name: "Meter" };
    const full = clientForm.view(await editing([], [project]), false).text;
    expect(full).toContain(HINT);
    expect(full).not.toContain("Delete client");
  });

  it.each([
    [[], "Delete Havneby? This cannot be undone."],
    [
      ["havneby"],
      "Delete Havneby? Its Azure DevOps connection (havneby) and its saved token are removed from your keyring. The token still works in Azure DevOps until you revoke it there. This cannot be undone.",
    ],
    [
      ["havneby", "port-shared"],
      "Delete Havneby? Its Azure DevOps connections (havneby, port-shared) and their saved tokens are removed from your keyring. The tokens still work in Azure DevOps until you revoke them there. This cannot be undone.",
    ],
  ])("asks with the saved organizations %j", async (organizations, ask) => {
    const fetch = reply(null);
    let s = await editing(organizations);
    // The saved name and organizations count, not what is typed.
    s = clientForm.edit(s, "client.name", "Port");
    s = clientForm.edit(s, "client.connections.havneby.organization", "other");
    const step = clientForm.act(s, "delete");
    expect(step.confirm?.ask).toBe(ask);
    expect(step.state).toBe(s);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is disabled with another text while deleting", async () => {
    const out = clientForm.view((await asked()).busy, true).text;
    expect(out).toContain('data-act="delete" disabled>Deleting...<');
    expect(out).toContain('class="button strong" disabled>Save</button>');
  });

  it("deletes, and names the gone row so focus goes to Add project", async () => {
    const confirm = await asked();
    const fetch = reply(null);
    const step = await confirm.run();
    expect(fetch.mock.calls).toEqual([
      ["/api/delete", expect.objectContaining({ body: '{"clientId":"k"}' })],
    ]);
    expect(step.done).toEqual({
      message: "Done. Havneby is deleted.",
      rowKey: "client:k",
    });
  });

  it.each([503, 409])("keeps the form after %i", async (status) => {
    const confirm = await asked();
    reply({ error: "No <keyring>" }, status);
    const step = await confirm.run();
    expect(step.done).toBeUndefined();
    expect(step.focus).toBe("delete");
    const out = clientForm.view(step.state, false).text;
    expect(out).toContain('value="Havneby"');
    expect(out).toContain(
      'role="alert">Could not delete: No &#60;keyring&#62;</p>',
    );
    expect(out).toContain('data-act="delete">Delete client<');
  });

  it("never deletes on Enter, which saves", async () => {
    const s = await editing();
    // Enter presses the first submit button, so delete must not be one.
    expect(clientForm.view(s, false).text).toMatch(
      /<button type="button"[^>]*data-act="delete"/,
    );
    const fetch = reply(null);
    await clientForm.submit(s);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(["/api/config"]);
  });
});

describe("clientForm unknown id", () => {
  it.each(["nope", "nope:c1"])("opens nothing for %s", async (arg) => {
    expect(await clientForm.open(arg, state)).toBeNull();
  });
});
