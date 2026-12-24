// The edit client form (route #client=<id>[:<connectionId>]).

import { ApiError, type Client, deleteClient, saveConfig } from "./api.js";
import {
  addConnection,
  checkClient,
  cleanClient,
  clientFieldsView,
  clientLive,
  editClient,
} from "./client-fields.js";
import { askDelete, deleteButton } from "./delete.js";
import { html } from "./html.js";
import { emptySay } from "./say.js";
import type { FieldError, Form } from "./screen.js";

type ClientForm = {
  client: Client;
  /** For the title and the delete confirm, not what is typed. */
  saved: Client;
  hasProjects: boolean;
  deleting?: boolean;
  deleteError?: string;
  branches: string[];
  /** Opened to paste a new token. */
  forToken: boolean;
  errors?: FieldError[];
  saveError?: string;
};

function confirmWords({ name, connections = [] }: Client): string {
  if (!connections.length) return `Delete ${name}? This cannot be undone.`;
  const organizations = connections.map((c) => c.organization).join(", ");
  const removed =
    connections.length === 1
      ? `connection (${organizations}) and its saved token are removed from your keyring. The token still works in Azure DevOps until you revoke it there.`
      : `connections (${organizations}) and their saved tokens are removed from your keyring. The tokens still work in Azure DevOps until you revoke them there.`;
  return `Delete ${name}? Its Azure DevOps ${removed} This cannot be undone.`;
}

export const clientForm: Form<ClientForm> = {
  open: async (arg, app) => {
    const [id, connectionId] = arg.split(":");
    const client = app.config.clients.find((c) => c.id === id);
    if (!client) return null;
    const branches = app.sessions.flatMap((s) =>
      s.clientId === id && s.branch ? [s.branch] : [],
    );
    const forToken = !!client.connections?.some((c) => c.id === connectionId);
    return {
      state: {
        client,
        saved: client,
        hasProjects: app.config.projects.some((p) => p.clientId === id),
        branches,
        forToken,
      },
      focus: forToken ? `client.connections.${connectionId}.token` : undefined,
    };
  },
  view: (s, busy) => html`<h1 tabindex="-1">Edit ${s.saved.name}</h1>
<form aria-label="Edit ${s.saved.name}" novalidate>
<div class="fields">${clientFieldsView(s.client, s.errors ?? [], s.branches)}</div>
${s.saveError ? html`<p class="error" role="alert">${s.saveError}</p>` : ""}
${s.deleteError ? html`<p class="error" role="alert">Could not delete: ${s.deleteError}</p>` : ""}
<p class="buttons"><button type="submit" class="button strong"${busy ? " disabled" : ""}>${busy && !s.deleting ? "Saving..." : "Save"}</button><a class="link" href="#">Cancel</a></p>
${s.hasProjects ? html`<p class="hint">To delete this client, delete its projects first.</p>` : deleteButton("client", s.deleting, busy)}
</form>`,
  say: (s) => ({
    ...emptySay(),
    words: s.forToken
      ? `Paste a new token for ${s.saved.name}. It goes straight to your system keyring.`
      : `You're changing ${s.saved.name}. Changes here count for old sessions too.`,
    pose: "tilt",
    color: s.client.color ?? "",
  }),
  edit: (s, name, value) => ({
    ...s,
    client: editClient(s.client, name, value),
  }),
  live: (s) => clientLive(s.client, s.branches),
  act: (s, action) => {
    if (action === "delete" && !s.hasProjects) {
      const { id, name } = s.saved;
      return askDelete(
        s,
        { ...s, saveError: undefined, deleteError: undefined },
        confirmWords(s.saved),
        () => deleteClient(id),
        // The row is gone, so focus goes to "Add project".
        { message: `Done. ${name} is deleted.`, rowKey: `client:${id}` },
      );
    }
    if (action !== "add-connection") return { state: s };
    const { client, focus } = addConnection(s.client);
    return { state: { ...s, client }, focus };
  },
  submit: async (s) => {
    const errors = checkClient(s.client);
    if (errors.length) {
      return {
        state: { ...s, errors, saveError: undefined, deleteError: undefined },
        focus: errors[0]?.field,
      };
    }
    const client = cleanClient(s.client);
    try {
      await saveConfig({ client });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      return {
        state: {
          ...s,
          errors: [],
          deleteError: undefined,
          saveError: `Could not save: ${err.message}`,
        },
      };
    }
    return {
      state: s,
      done: {
        message: `Saved. ${client.name} is up to date.`,
        rowKey: `client:${client.id}`,
      },
    };
  },
};
