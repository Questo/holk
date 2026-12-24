// A new project from a folder (route #project=<path>), or a saved one (#edit=<id>).

import {
  ApiError,
  type Client,
  deleteProject,
  type Project,
  readFolder,
  saveConfig,
} from "./api.js";
import {
  addConnection,
  checkClient,
  clientFieldsView,
  clientLive,
  editClient,
} from "./client-fields.js";
import { folderError } from "./folder-step.js";
import { COLORS, type Html, html, nestBox, plural } from "./html.js";
import {
  checkProject,
  draftFromFolder,
  draftFromProject,
  type ProjectDraft,
  samePath,
  toSaveBody,
} from "./project-draft.js";
import type { FieldError, Form, State, Step } from "./screen.js";
import { previewHtml } from "./ticket.js";

type ProjectForm = {
  app: State;
  /** Missing when the folder gives no form. */
  draft?: ProjectDraft;
  /** The project as saved, when editing. */
  saved?: Project;
  words: string;
  errors: FieldError[];
  saveError: string;
  reset: boolean;
  deleting?: boolean;
  deleteError?: string;
};

const PATH_FIELD = /^paths\.(\d+)\.(path|connectionId|repo)$/;
const CANCEL = html`<a class="link" href="#">Cancel</a>`;

const clientOf = (app: State, draft: ProjectDraft): Client | undefined =>
  draft.clientId === "new"
    ? draft.client
    : app.config.clients.find((c) => c.id === draft.clientId);

function branchesOf(app: State, draft: ProjectDraft): string[] {
  const paths = new Set<string | null>(draft.paths.map((p) => p.path));
  return app.sessions.flatMap((s) =>
    paths.has(s.path) && s.branch ? [s.branch] : [],
  );
}

const projectPreview = (app: State, draft: ProjectDraft) =>
  previewHtml(
    draft.ticketRegex || (clientOf(app, draft)?.ticketRegex ?? ""),
    branchesOf(app, draft),
  );

const titleOf = ({ saved }: ProjectForm) =>
  saved ? `Edit ${saved.name}` : "Add project";

/** "" while every saved folder is still there. */
function removedWords({ saved }: ProjectForm, draft: ProjectDraft): string {
  const kept = new Set(draft.paths.map((p) => samePath(p.path)));
  return saved?.paths?.some((p) => !kept.has(samePath(p.path)))
    ? `Past sessions in removed folders will no longer count for ${saved.name}.`
    : "";
}

function check(app: State, draft: ProjectDraft): FieldError[] {
  const errors = checkProject(draft, app.config);
  if (draft.clientId !== "new") return errors;
  errors.push(...checkClient(draft.client));
  // An unnamed new connection is dropped on save, so a folder must not use it.
  for (const c of draft.client.connections ?? []) {
    const used = draft.paths.some((p) => p.connectionId === c.id);
    if (used && !c.organization.trim() && !c.token)
      errors.push({
        field: `client.connections.${c.id}.organization`,
        message: "Enter the organization name.",
      });
  }
  return errors;
}

/** Last in the edit form. Only a project that is saved empty can be deleted. */
function deleteView({ saved, deleting }: ProjectForm, busy: boolean): Html {
  if (!saved) return html``;
  return saved.paths?.length
    ? html`<p class="hint">To delete this project, remove its folders and save.</p>`
    : html`<p class="buttons"><button type="button" class="button plain" name="delete" data-act="delete"${busy ? " disabled" : ""}>${deleting ? "Deleting..." : "Delete project"}</button></p>`;
}

/** The saved name and client, not what is typed. */
function askDelete(s: ProjectForm, saved: Project): Step<ProjectForm> {
  const state = { ...s, saveError: "", deleteError: "" };
  return {
    state: s,
    confirm: {
      ask: `Delete ${saved.name}? This cannot be undone.`,
      busy: { ...state, deleting: true },
      run: async () => {
        try {
          await deleteProject(saved.id);
        } catch (err) {
          if (!(err instanceof ApiError)) throw err;
          return {
            state: { ...state, deleteError: err.message },
            focus: "delete",
          };
        }
        return {
          state,
          done: {
            message: `Done. ${saved.name} is deleted.`,
            rowKey: `client:${saved.clientId}`,
          },
        };
      },
    },
  };
}

function formView(s: ProjectForm, draft: ProjectDraft, busy: boolean): Html {
  const { app, errors } = s;
  const client = clientOf(app, draft);
  const invalid = (field: string) => errors.some((e) => e.field === field);
  const attrs = (field: string, name = field) =>
    html`name="${name}"${invalid(field) ? html` aria-invalid="true" aria-describedby="${name}-error"` : ""}`;
  const message = (field: string, name = field) =>
    errors
      .filter((e) => e.field === field)
      .map((e) => html`<p class="error" id="${name}-error">${e.message}</p>`);
  const input = (label: string, field: string, value: string, extra: Html) =>
    html`<div><label>${label}<input ${attrs(field)} value="${value}" ${extra}></label>${message(field)}</div>`;
  const option = (value: string, text: string, chosen: string) =>
    html`<option value="${value}"${value === chosen ? " selected" : ""}>${text}</option>`;

  const paths = draft.paths.map(({ path, connectionId, repo }, i) => {
    const field = `paths.${i}`;
    return html`<div class="pair">
${input("Folder", `${field}.path`, path, html`spellcheck="false" autocomplete="off"`)}
<div><label>Pull requests from<select name="${field}.connectionId">${option("", "AI use only", connectionId)}${(client?.connections ?? []).map((c) => option(c.id, c.organization || "New organization", connectionId))}</select></label></div>
${connectionId ? input("Repository", `${field}.repo`, repo, html`spellcheck="false"`) : ""}
<button type="button" class="link" data-act="remove:${i}">Remove<span class="sr"> ${path}</span></button>
</div>`;
  });

  const knownColor = (color: string) =>
    Object.values(COLORS).find((c) => c === color.toUpperCase());
  const choices = [["Same as client", ""], ...Object.entries(COLORS)];
  // A hand-set color stays a choice, also after another one is picked.
  const hand = s.saved?.color;
  if (hand && !knownColor(hand)) choices.push(["Current color", hand]);
  const chosen = knownColor(draft.color) ?? draft.color;
  const colors = choices.map(([name = "", value = ""]) => {
    const shown = !value || name === "Current color";
    // The saved spelling is kept, so an unchanged color is saved as it was.
    const sent = value === chosen ? draft.color : value;
    return html`<label title="${name}"><input type="radio" name="color" value="${sent}"${value === chosen ? " checked" : ""}>${nestBox(value || (client?.color ?? ""), false)}<span${shown ? "" : html` class="sr"`}>${name}</span></label>`;
  });
  const open = s.saved || invalid("ticketRegex") || invalid("pollMinutes");

  return html`<form aria-label="${titleOf(s)}" novalidate>
<div class="fields">
${input("Project name", "name", draft.name, html``)}
<div><label>Client<select ${attrs("clientId")}>${option("", "Choose a client", draft.clientId)}${app.config.clients.map((c) => option(c.id, c.name, draft.clientId))}${option("new", "New client", draft.clientId)}</select></label>${message("clientId")}${s.reset ? html`<p class="hint">Pull request source was reset. Choose it again for each folder.</p>` : ""}</div>
${draft.clientId === "new" ? html`<fieldset class="inner"><legend>New client</legend>${clientFieldsView(draft.client, errors, branchesOf(app, draft))}</fieldset>` : ""}
${paths}
${s.saved ? html`<p class="hint" id="project-removed">${removedWords(s, draft)}</p>` : ""}
<div><button type="button" class="link" ${attrs("paths", "add-path")} data-act="add-path">Add another folder</button>${message("paths", "add-path")}</div>
<details${open ? " open" : ""}><summary>Color, tickets and timing</summary><div class="fields">
<fieldset class="colors"><legend>Color</legend>${colors}</fieldset>
<div><label>Ticket pattern<input ${attrs("ticketRegex")} value="${draft.ticketRegex}" placeholder="${client?.ticketRegex}" spellcheck="false"></label>${message("ticketRegex")}<p class="hint" id="project-preview">${projectPreview(app, draft)}</p></div>
${input("Check pull requests every (minutes)", "pollMinutes", draft.pollMinutes, html`type="number" min="0" step="any"`)}
</div></details>
</div>
${s.saveError ? html`<p class="error" role="alert">Could not save: ${s.saveError}</p>` : ""}
${s.deleteError ? html`<p class="error" role="alert">Could not delete: ${s.deleteError}</p>` : ""}
<p class="buttons"><button type="submit" class="button strong"${busy ? " disabled" : ""}>${busy && !s.deleting ? "Saving..." : s.saved ? "Save" : "Add project"}</button>${CANCEL}</p>
${deleteView(s, busy)}
</form>`;
}

const view = (s: ProjectForm, busy: boolean): Html =>
  html`<h1 tabindex="-1">${titleOf(s)}</h1>${
    s.draft
      ? formView(s, s.draft, busy)
      : html`<p>${s.words}</p><p class="buttons">${CANCEL}</p>`
  }`;

/** The `name` of the first invalid element on the page. */
function firstInvalid(s: ProjectForm): string | undefined {
  const page = view(s, false).text;
  const at = (name: string) => page.indexOf(`name="${name}"`);
  return s.errors
    .map((e) => (e.field === "paths" ? "add-path" : e.field))
    .sort((a, b) => at(a) - at(b))[0];
}

/** Another client has other connections, so an old choice cannot stay. */
function chooseClient(s: ProjectForm, draft: ProjectDraft, clientId: string) {
  const next = { ...draft, clientId };
  const has = new Set(clientOf(s.app, next)?.connections?.map((c) => c.id));
  let reset = false;
  next.paths = draft.paths.map((p) => {
    if (!p.connectionId || has.has(p.connectionId)) return p;
    reset = true;
    return { ...p, connectionId: "" };
  });
  // The hint stays while a folder has no source, also over further changes.
  reset ||= s.reset && next.paths.some((p) => !p.connectionId);
  return { ...s, draft: next, reset };
}

export const projectForm: Form<ProjectForm> = {
  open: async (path, app) => {
    const state = { app, words: "", errors: [], saveError: "", reset: false };
    const none = (words: string) => ({ state: { ...state, words } });
    try {
      const folder = await readFolder(path);
      const error = folderError(folder, app);
      if (error) return none(error);
      const { draft, words } = draftFromFolder(folder, app.config);
      return { state: { ...state, draft, words } };
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      return none(err.message);
    }
  },
  view,
  say: ({ app, draft, words }) => ({
    words,
    pose: "tilt",
    color: draft ? draft.color || (clientOf(app, draft)?.color ?? "") : "",
    count: 0,
    actions: html``,
  }),
  edit: (s, name, value) => {
    const { draft } = s;
    if (!draft) return s;
    if (name.startsWith("client."))
      return {
        ...s,
        draft: { ...draft, client: editClient(draft.client, name, value) },
      };
    if (name === "clientId") return chooseClient(s, draft, value);
    const [, index, key] = PATH_FIELD.exec(name) ?? [];
    if (key) {
      const paths = draft.paths.map((p, i) =>
        i === Number(index) ? { ...p, [key]: value } : p,
      );
      return { ...s, draft: { ...draft, paths } };
    }
    if (
      name === "name" ||
      name === "color" ||
      name === "ticketRegex" ||
      name === "pollMinutes"
    )
      return { ...s, draft: { ...draft, [name]: value } };
    return s;
  },
  live: (s): Record<string, Html> => {
    const { app, draft } = s;
    return draft
      ? {
          ...clientLive(draft.client, branchesOf(app, draft)),
          "project-preview": projectPreview(app, draft),
          "project-removed": html`${removedWords(s, draft)}`,
        }
      : {};
  },
  act: (s, action) => {
    const { draft } = s;
    if (!draft) return { state: s };
    if (action === "delete" && s.saved) return askDelete(s, s.saved);
    if (action === "add-connection") {
      const { client, focus } = addConnection(draft.client);
      return { state: { ...s, draft: { ...draft, client } }, focus };
    }
    // Rows move, so the folder errors no longer match them.
    const errors = s.errors.filter((e) => !e.field.startsWith("paths"));
    if (action === "add-path") {
      const added = { path: "", connectionId: "", repo: "" };
      const paths = [...draft.paths, added];
      return {
        state: { ...s, errors, draft: { ...draft, paths } },
        focus: `paths.${paths.length - 1}.path`,
      };
    }
    const paths = draft.paths.filter((_, i) => action !== `remove:${i}`);
    return {
      state: { ...s, errors, draft: { ...draft, paths } },
      focus: "add-path",
    };
  },
  submit: async (s) => {
    const { app, draft } = s;
    if (!draft) return { state: s };
    const errors = check(app, draft);
    const state = { ...s, errors, saveError: "", deleteError: "" };
    if (errors.length) return { state, focus: firstInvalid(state) };

    // shortcut: the whole entry is replaced, so a folder assigned from another tab
    // while the form is open is lost. Merge on save if that happens in practice.
    const body = toSaveBody(draft, app.config);
    try {
      await saveConfig(body);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      return { state: { ...state, saveError: err.message } };
    }
    const client = body.client ?? clientOf(app, draft);
    const news = body.project?.paths?.some((p) => p.connectionId);
    const then = news
      ? `I'll check its pull requests every ${plural(Number(draft.pollMinutes), "minute")}.`
      : "I'll count your AI use there.";
    return {
      state,
      done: {
        message: s.saved
          ? `Saved. ${body.project?.name} is up to date.`
          : `Done. ${body.project?.name} belongs to ${client?.name}. ${then}`,
        rowKey: `project:${draft.id}`,
      },
    };
  },
};

export const editForm: Form<ProjectForm> = {
  ...projectForm,
  open: async (id, app) => {
    const saved = app.config.projects.find((p) => p.id === id);
    if (!saved) return null;
    const draft = draftFromProject(saved, app.config);
    const words = `You're changing ${saved.name}. Changes here count for old sessions too.`;
    const state = { app, saved, draft, words };
    return { state: { ...state, errors: [], saveError: "", reset: false } };
  },
};
