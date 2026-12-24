import type { Client, Config, Folder, SaveBody } from "./api.js";
import type { FieldError } from "./screen.js";

export type ProjectDraft = {
  id: string;
  name: string;
  /** "", "new" or a client id. */
  clientId: string;
  /** The new client, when `clientId` is "new". */
  client: Client;
  color: string;
  ticketRegex: string;
  pollMinutes: string;
  paths: { path: string; connectionId: string; repo: string }[];
};

export function draftFromFolder(
  _folder: Folder,
  _config: Config,
): { draft: ProjectDraft; words: string } {
  const draft = {
    id: "",
    name: "",
    clientId: "",
    client: { id: "", name: "" },
    color: "",
    ticketRegex: "",
    pollMinutes: "",
    paths: [],
  };
  return { draft, words: "" };
}

export function checkProject(
  _draft: ProjectDraft,
  _config: Config,
): FieldError[] {
  return [];
}

export function toSaveBody(_draft: ProjectDraft, _config: Config): SaveBody {
  return {};
}
