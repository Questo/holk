import { describe, expect, it } from "vitest";
import type { Client, Connection } from "./api.js";
import {
  addConnection,
  checkClient,
  cleanClient,
  clientFieldsView,
  clientLive,
  editClient,
} from "./client-fields.js";

const connection = (extra: Partial<Connection> = {}): Connection => ({
  id: "c1",
  provider: "azure-devops",
  organization: "havneby",
  ...extra,
});
const client = (extra: Partial<Client> = {}): Client => ({
  id: "k",
  name: "Havneby",
  color: "#2A6DA6",
  ticketRegex: "HAV-\\d+",
  connections: [connection({ tokenState: "ok" })],
  ...extra,
});
const view = (c: Client) => clientFieldsView(c, [], []).text;

describe("clientFieldsView", () => {
  it("shows the client fields", () => {
    const text = view(client());
    for (const words of [
      "Client name",
      "Color",
      "Ticket pattern",
      "Azure DevOps organization",
      "Access token",
      "Tokens go to your system keyring, never to a file.",
    ]) {
      expect(text).toContain(words);
    }
    expect(text).toMatch(/data-act="add-connection">Add another organization</);
    expect(text.match(/type="radio" name="client\.color"/g)).toHaveLength(8);
    expect(text).toContain('title="Red"');
    expect(text).toContain('<span class="sr">Red</span>');
    expect(text).toContain('data-paint="#B23A2B"');
    expect(text).toContain('value="#2A6DA6" checked');
    expect(text).toContain('name="client.connections.c1.organization"');
  });

  it("never writes a token", () => {
    const text = view(
      client({ connections: [connection({ token: "s3cr3t" })] }),
    );
    const field = text.match(/<input type="password"[^>]*>/)?.[0];
    expect(field).toContain('name="client.connections.c1.token"');
    expect(field).not.toContain("value=");
    expect(text).not.toContain("s3cr3t");
  });

  it.each([
    ["ok", "Saved in your keyring."],
    ["unchecked", "Saved, not checked yet."],
    ["refused", "Azure DevOps refused the saved token."],
    ["missing", "Needed to read pull requests."],
    [undefined, "Needed to read pull requests."],
  ] as const)("links the text of token state %s", (tokenState, words) => {
    const text = view(client({ connections: [connection({ tokenState })] }));
    const id = "client.connections.c1.token-state";
    expect(text).toContain(`aria-describedby="${id}"`);
    expect(text).toContain(`id="${id}">${words}<`);
  });

  it("keeps a color outside the eight as the current color", () => {
    const text = view(client({ color: "#123456" }));
    expect(text).toContain('value="#123456" checked');
    expect(text).toContain("Current color");
    expect(view(client({ color: "#2a6da6" }))).not.toContain("Current color");
  });

  it("links each error to its field", () => {
    const c = client({
      name: " ",
      ticketRegex: "(",
      connections: [connection({ organization: "", tokenState: "ok" })],
    });
    const errors = checkClient(c);
    const { text } = clientFieldsView(c, errors, []);
    for (const { field, message } of errors) {
      const input = text.match(
        new RegExp(`<input [^>]*name="${field}"[^>]*>`),
      )?.[0];
      expect(input).toContain('aria-invalid="true"');
      expect(input).toContain(`${field}-error`);
      expect(text).toContain(`id="${field}-error">${message}<`);
    }
    expect(errors).toHaveLength(3);
  });
});

describe("clientLive", () => {
  it("updates the preview that the view shows", () => {
    const live = clientLive(client(), ["fix/HAV-1"]);
    expect(live["client-preview"]?.text).toContain("<b>HAV-1</b>");
    expect(clientFieldsView(client(), [], ["fix/HAV-1"]).text).toContain(
      `id="client-preview">${live["client-preview"]?.text}<`,
    );
  });
});

describe("editClient", () => {
  it("changes one field and leaves the input as it was", () => {
    const before = client();
    let after = editClient(before, "client.name", "Port");
    after = editClient(after, "client.color", "#B23A2B");
    after = editClient(after, "client.ticketRegex", "P-\\d");
    after = editClient(after, "client.connections.c1.organization", "port");
    after = editClient(after, "client.connections.c1.token", "t");
    expect(after).toMatchObject({
      name: "Port",
      color: "#B23A2B",
      ticketRegex: "P-\\d",
      connections: [{ id: "c1", organization: "port", token: "t" }],
    });
    expect(before).toEqual(client());
    expect(editClient(before, "client.id", "x")).toEqual(before);
  });
});

describe("checkClient", () => {
  const organization = {
    field: "client.connections.c1.organization",
    message: "Enter the organization name.",
  };

  it("passes a valid client", () => {
    expect(checkClient(client())).toEqual([]);
  });

  it.each([
    [{ name: "" }, { field: "client.name", message: "Enter a name." }],
    [
      { ticketRegex: "(" },
      { field: "client.ticketRegex", message: "This pattern is not valid." },
    ],
    [
      { connections: [connection({ organization: "", tokenState: "ok" })] },
      organization,
    ],
    [
      { connections: [connection({ organization: " ", token: "t" })] },
      organization,
    ],
  ])("refuses %j", (extra, error) => {
    expect(checkClient(client(extra))).toEqual([error]);
  });

  it("allows a new empty connection without token", () => {
    const c = client({ connections: [connection({ organization: "" })] });
    expect(checkClient(c)).toEqual([]);
  });
});

describe("cleanClient", () => {
  it("keeps saved connections and drops new empty ones and empty tokens", () => {
    const c = client({
      connections: [
        connection({ tokenState: "ok", token: "" }),
        connection({ id: "c2", organization: "" }),
        connection({ id: "c3", organization: "port", token: "t" }),
      ],
    });
    expect(cleanClient(c).connections).toStrictEqual([
      { id: "c1", provider: "azure-devops", organization: "havneby" },
      { id: "c3", provider: "azure-devops", organization: "port", token: "t" },
    ]);
  });
});

describe("addConnection", () => {
  it("adds an empty connection and focuses its field", () => {
    const { client: next, focus } = addConnection(client({ connections: [] }));
    expect(next.connections).toHaveLength(1);
    const id = next.connections?.[0]?.id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(next.connections).toEqual([connection({ id, organization: "" })]);
    expect(focus).toBe(`client.connections.${id}.organization`);
    expect(clientFieldsView(next, [], []).text).toContain(`name="${focus}"`);
  });
});
