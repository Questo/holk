// The edit client form (route #client=<id>[:<connectionId>]).

import { ApiError, type Client, saveConfig } from "./api.js";
import {
  addConnection,
  checkClient,
  cleanClient,
  clientFieldsView,
  clientLive,
  editClient,
} from "./client-fields.js";
import { html } from "./html.js";
import type { FieldError, Form } from "./screen.js";
import { stubSay } from "./stub-form.js";

type ClientForm = {
  client: Client;
  /** As saved, for the title. */
  name: string;
  branches: string[];
  /** Opened to paste a new token. */
  forToken: boolean;
  errors?: FieldError[];
  saveError?: string;
};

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
      state: { client, name: client.name, branches, forToken },
      focus: forToken ? `client.connections.${connectionId}.token` : undefined,
    };
  },
  view: (s, busy) => html`<h1 tabindex="-1">Edit ${s.name}</h1>
<form aria-label="Edit ${s.name}" novalidate>
<div class="fields">${clientFieldsView(s.client, s.errors ?? [], s.branches)}</div>
${s.saveError ? html`<p class="error" role="alert">${s.saveError}</p>` : ""}
<p class="buttons"><button type="submit" class="button strong"${busy ? " disabled" : ""}>${busy ? "Saving..." : "Save"}</button><a class="link" href="#">Cancel</a></p>
</form>`,
  say: (s) => ({
    ...stubSay(),
    words: s.forToken
      ? `Paste a new token for ${s.name}. It goes straight to your system keyring.`
      : `You're changing ${s.name}. Changes here count for old sessions too.`,
    pose: "tilt",
    color: s.client.color ?? "",
  }),
  edit: (s, name, value) => ({
    ...s,
    client: editClient(s.client, name, value),
  }),
  live: (s) => clientLive(s.client, s.branches),
  act: (s, action) => {
    if (action !== "add-connection") return { state: s };
    const { client, focus } = addConnection(s.client);
    return { state: { ...s, client }, focus };
  },
  submit: async (s) => {
    const errors = checkClient(s.client);
    if (errors.length) {
      return {
        state: { ...s, errors, saveError: undefined },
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
