// The "Read folder" step (route #add).

import { ApiError, type Folder, readFolder } from "./api.js";
import { html } from "./html.js";
import type { Form, State, Step } from "./screen.js";
import { stubSay } from "./stub-form.js";

/** Why a read folder cannot become a new project, or "". */
export function folderError(folder: Folder, app: State): string {
  const known =
    folder.exists || app.folders.some((f) => f.path === folder.path);
  if (!known) return "I can't find that folder.";
  const owner = app.config.projects.find((p) =>
    p.paths?.some(
      (rule) => rule.path.replace(/(?<=.)\/+$/, "") === folder.path,
    ),
  );
  return owner ? `${owner.name} already has this folder.` : "";
}

type FolderStep = {
  path: string;
  app: State;
  error?: string;
};

export const folderStep: Form<FolderStep> = {
  open: async (_arg, app) => ({ state: { path: "", app }, focus: "path" }),
  view: (s, busy) => html`<h1 tabindex="-1">Add project</h1>
<form aria-label="Add project" novalidate>
<div class="fields"><div>
<label>Folder<input name="path" value="${s.path}" list="loose-folders" placeholder="/home/you/work/project" spellcheck="false" autocomplete="off"${s.error ? html` aria-invalid="true" aria-describedby="path-error"` : ""}></label>
${s.error ? html`<p class="error" id="path-error">${s.error}</p>` : ""}
<datalist id="loose-folders">${s.app.folders.map((f) => html`<option value="${f.path}">`)}</datalist>
</div></div>
<p class="buttons"><button type="submit" class="button strong"${busy ? " disabled" : ""}>${busy ? "Reading..." : "Read folder"}</button><button type="button" class="link" data-act="cancel">Cancel</button></p>
</form>`,
  say: () => ({
    ...stubSay(),
    words: "Which folder is it? I'll read the rest from its git remote.",
    pose: "tilt",
  }),
  edit: (s, name, value) => (name === "path" ? { ...s, path: value } : s),
  live: () => ({}),
  act: (state) => ({ state, go: "" }),
  submit: async (s) => {
    const typed = s.path.trim();
    if (!typed) return fail(s, "Add a folder.");
    let folder: Folder;
    try {
      folder = await readFolder(typed);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      return fail(s, err.message);
    }
    const error = folderError(folder, s.app);
    if (error) return fail(s, error);
    return { state: s, go: `#project=${encodeURIComponent(folder.path)}` };
  },
};

const fail = (s: FolderStep, error: string): Step<FolderStep> => ({
  state: { ...s, error },
  focus: "path",
});
