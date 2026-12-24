// The client fields, used by the client form and the project form.
// Field names start with "client.". A connection field is
// "client.connections.<connectionId>.organization" or ".token".
// "Add another organization" has data-act="add-connection".

import type { Client, Connection, TokenState } from "./api.js";
import { COLORS, type Html, html, nestBox } from "./html.js";
import type { FieldError } from "./screen.js";
import { previewHtml } from "./ticket.js";

const TOKEN_WORDS: Record<TokenState, string> = {
  ok: "Saved in your keyring.",
  unchecked: "Saved, not checked yet.",
  refused: "Azure DevOps refused the saved token.",
  missing: "Needed to read pull requests.",
};

const CONNECTION_FIELD = /^client\.connections\.(.*)\.(organization|token)$/;

const fieldOf = (id: string, key: "organization" | "token") =>
  `client.connections.${id}.${key}`;

const preview = (client: Client, branches: string[]) =>
  previewHtml(client.ticketRegex ?? "", branches);

export function clientFieldsView(
  client: Client,
  errors: FieldError[],
  branches: string[],
): Html {
  const errorOf = (field: string) => errors.find((e) => e.field === field);
  /** The attributes that name a field and link its texts. */
  const attrs = (field: string, ...described: string[]) => {
    const error = errorOf(field);
    const ids = error ? [...described, `${field}-error`] : described;
    return html`name="${field}"${error ? html` aria-invalid="true"` : ""}${ids.length ? html` aria-describedby="${ids.join(" ")}"` : ""}`;
  };
  const message = (field: string) => {
    const error = errorOf(field);
    return error
      ? html`<p class="error" id="${field}-error">${error.message}</p>`
      : "";
  };

  const current = client.color ?? "";
  const known = Object.values(COLORS).find((c) => c === current.toUpperCase());
  const colors = Object.entries(COLORS);
  if (current && !known) colors.push(["Current color", current]);
  const radios = colors.map(
    ([name, value]) =>
      html`<label title="${name}"><input type="radio" name="client.color" value="${value}"${value === (known ?? current) ? " checked" : ""}>${nestBox(value, false)}<span${name === "Current color" ? "" : html` class="sr"`}>${name}</span></label>`,
  );

  const connections = (client.connections ?? []).map((c) => {
    const organization = fieldOf(c.id, "organization");
    const token = fieldOf(c.id, "token");
    return html`<fieldset><legend>${c.organization || "New organization"}</legend><div class="pair">
<div><label>Azure DevOps organization<input ${attrs(organization)} value="${c.organization}" spellcheck="false"></label>${message(organization)}</div>
<div><label>Access token<input type="password" ${attrs(token, `${token}-state`)} autocomplete="off"></label><p class="hint" id="${token}-state">${TOKEN_WORDS[c.tokenState ?? "missing"]}</p></div>
</div></fieldset>`;
  });

  return html`<div><label>Client name<input ${attrs("client.name")} value="${client.name}"></label>${message("client.name")}</div>
<fieldset class="colors"><legend>Color</legend>${radios}</fieldset>
<div><label>Ticket pattern<input ${attrs("client.ticketRegex", "client-preview")} value="${client.ticketRegex}" spellcheck="false"></label>${message("client.ticketRegex")}<p class="hint" id="client-preview">${preview(client, branches)}</p></div>
${connections}
<div><button type="button" class="link" data-act="add-connection">Add another organization</button><p class="hint">Tokens go to your system keyring, never to a file.</p></div>`;
}

export function editClient(
  client: Client,
  name: string,
  value: string,
): Client {
  if (name === "client.name") return { ...client, name: value };
  if (name === "client.color") return { ...client, color: value };
  if (name === "client.ticketRegex") return { ...client, ticketRegex: value };
  const [, id, key] = CONNECTION_FIELD.exec(name) ?? [];
  if (!key) return client;
  return {
    ...client,
    connections: client.connections?.map((c) =>
      c.id === id ? { ...c, [key]: value } : c,
    ),
  };
}

export function addConnection(client: Client): {
  client: Client;
  focus: string;
} {
  const added: Connection = {
    id: crypto.randomUUID(),
    provider: "azure-devops",
    organization: "",
  };
  return {
    client: {
      ...client,
      connections: [...(client.connections ?? []), added],
    },
    focus: fieldOf(added.id, "organization"),
  };
}

/** Only a saved connection has a token state. */
const isSaved = (c: Connection) => c.tokenState !== undefined;

export function checkClient(client: Client): FieldError[] {
  const errors: FieldError[] = [];
  if (!client.name.trim()) {
    errors.push({ field: "client.name", message: "Enter a name." });
  }
  try {
    new RegExp(client.ticketRegex ?? "");
  } catch {
    errors.push({
      field: "client.ticketRegex",
      message: "This pattern is not valid.",
    });
  }
  for (const c of client.connections ?? []) {
    if (!c.organization.trim() && (isSaved(c) || c.token)) {
      errors.push({
        field: fieldOf(c.id, "organization"),
        message: "Enter the organization name.",
      });
    }
  }
  return errors;
}

export function cleanClient(client: Client): Client {
  const connections = (client.connections ?? [])
    .filter((c) => isSaved(c) || c.organization.trim() || c.token)
    .map(({ id, organization, token }): Connection => {
      const kept: Connection = {
        id,
        provider: "azure-devops",
        organization: organization.trim(),
      };
      const typed = token?.trim(); // A pasted space must not replace the stored token.
      if (typed) kept.token = typed;
      return kept;
    });
  return { ...client, name: client.name.trim(), connections };
}

export function clientLive(
  client: Client,
  branches: string[],
): Record<string, Html> {
  return { "client-preview": preview(client, branches) };
}
