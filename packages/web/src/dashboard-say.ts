import type { Dash } from "./dashboard-model.js";
import { emptySay } from "./say.js";
import type { Say } from "./screen.js";

/** What Pellet says on the dashboard. A stub until it is built. */
export function dashboardSay(_dash: Dash): Say {
  return emptySay();
}
