// The contract between the entry (clients.ts) and the screen modules. Types only.
//
// Routes (location hash):
//   ""                                the list
//   #add                              read a folder
//   #project=<encoded path>           a new project from that folder
//   #client=<id>[:<connectionId>]     edit a client, with focus in that token field
//   #edit=<id>                        edit a saved project
//
// Markup:
//   data-row="<rowKey>"   a row. Row keys: client:<id>, project:<id>, folder:<path>
//   data-pick="<rowKey>"  picks that row
//   data-act="<action>"   calls Form.act
//   data-paint="<color>"  a color. No style attribute (ADR 0008).
//   name="<field>"        a field. Edits and Step.focus find it by this name.
// A password value is never written into HTML.

import type { Config, Session } from "./api.js";
import type { Html } from "./html.js";

export type LooseFolder = {
  path: string;
  branch: string | null;
  lastTime: number;
};

export type State = {
  config: Config;
  sessions: Session[];
  folders: LooseFolder[];
  /** "" when the folders were read. */
  foldersError: string;
  online: boolean;
  /** A row key. */
  picked: string | null;
  /** What was just saved, or "". */
  done: string;
  /** Set when `done` tells about an ignore change. */
  doneKind?: "ignored" | "stopped";
  /** A failed "Ignore" (`ignored` true) or "Stop ignoring". */
  ignoreError?: { ignored: boolean; message: string };
};

export type Say = {
  words: string;
  pose: "calm" | "tilt" | "happy" | "asleep";
  color: string;
  count: number;
  actions: Html;
};

export type FieldError = { field: string; message: string };

export type Step<S> = {
  state: S;
  /** The `name` of the element to focus, buttons included. */
  focus?: string;
  /** A full hash such as `#project=…`, or "" for the list: test `!== undefined`. */
  go?: string;
  done?: { message: string; rowKey: string };
  /** Asked with a native confirm. `busy` is drawn while `run` is on its way. */
  confirm?: { ask: string; busy: S; run(): Promise<Step<S>> };
};

export type Form<S> = {
  /**
   * `arg` is the text after `=`, percent-decoded, or "" for `#add`. The entry
   * picks the form from the route. Null shows the list.
   */
  open(arg: string, state: State): Promise<Step<S> | null>;
  view(s: S, busy: boolean): Html;
  say(s: S): Say;
  edit(s: S, name: string, value: string): S;
  /** Element id to its new content, after text input. */
  live(s: S): Record<string, Html>;
  act(s: S, action: string): Step<S>;
  submit(s: S): Promise<Step<S>>;
};
