import { describe, expect, it } from "vitest";
import type { Client, Config, Folder } from "./api.js";
import * as fields from "./client-fields.js";
import { clientForm } from "./client-form.js";
import { folderStep } from "./folder-step.js";
import { footView, guideView } from "./guide.js";
import { listView } from "./list.js";
import { listSay } from "./list-say.js";
import * as draft from "./project-draft.js";
import { projectForm } from "./project-form.js";
import type { State } from "./screen.js";
import { previewHtml, ticketIn } from "./ticket.js";
import "./clients.js";
import "./state.js";

const config: Config = { mascot: true, clients: [], projects: [] };
const client: Client = { id: "c", name: "C" };
const folder: Folder = { path: "/a", exists: true, remote: null };
const state: State = {
  config,
  sessions: [],
  folders: [],
  foldersError: "",
  online: true,
  picked: null,
  done: "",
};

describe("stubs do not throw", () => {
  it.each(Object.entries({ folderStep, projectForm, clientForm }))(
    "%s",
    async (_name, form) => {
      const step = await form.open("", state);
      const s = step?.state;
      form.view(s, false);
      form.say(s);
      form.edit(s, "name", "x");
      form.live(s);
      form.act(s, "x");
      await expect(form.submit(s)).resolves.toBeDefined();
    },
  );

  it("the list, the guide and the helpers", () => {
    expect(() => {
      listView(state);
      guideView(listSay(state), config);
      footView(config);
      fields.clientFieldsView(client, [], []);
      fields.editClient(client, "client.name", "x");
      fields.addConnection(client);
      fields.checkClient(client);
      fields.cleanClient(client);
      fields.clientLive(client, []);
      ticketIn("(", "main");
      previewHtml("(", []);
      const made = draft.draftFromFolder(folder, config);
      draft.checkProject(made.draft, config);
      draft.toSaveBody(made.draft, config);
    }).not.toThrow();
  });
});
