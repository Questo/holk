// The client fields, used by the client form and the project form.
// Field names start with "client.".

import type { Client } from "./api.js";
import { type Html, html } from "./html.js";
import type { FieldError } from "./screen.js";

export function clientFieldsView(
  _client: Client,
  _errors: FieldError[],
  _branches: string[],
): Html {
  return html``;
}

export function editClient(
  client: Client,
  _name: string,
  _value: string,
): Client {
  return client;
}

export function addConnection(client: Client): {
  client: Client;
  focus: string;
} {
  return { client, focus: "" };
}

export function checkClient(_client: Client): FieldError[] {
  return [];
}

export function cleanClient(client: Client): Client {
  return client;
}

export function clientLive(
  _client: Client,
  _branches: string[],
): Record<string, Html> {
  return {};
}
