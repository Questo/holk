import type { Say, State } from "./screen.js";
import { stubSay } from "./stub-form.js";

export function listSay(_state: State): Say {
  return stubSay();
}
