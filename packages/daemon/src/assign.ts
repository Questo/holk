import { type Config, updateConfig } from "./config.js";
import { mainRepoRoot, norm } from "./projects.js";
import type { Store } from "./store.js";

export class UnknownProjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnknownProjectError";
  }
}

export class DuplicateRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DuplicateRuleError";
  }
}

// norm turns "/" and "//" into "", but those mean the root; "" stays "".
export const key = (p: string) => norm(p) || (p ? "/" : "");

/** The path a new rule stores: the main repository root, else the saved root. */
export async function resolveRoot(
  rawPath: string,
  store: Pick<Store, "getRoot">,
) {
  const clean = key(rawPath);
  const gitRoot = await mainRepoRoot(clean);
  const path = key(gitRoot ?? store.getRoot(clean) ?? clean);
  return { clean, gitRoot, path };
}

export async function assignPath(
  configFile: string,
  store: Pick<Store, "getRoot" | "setRoot">,
  rawPath: string,
  projectId: string,
): Promise<{ path: string; config: Config }> {
  const { clean, gitRoot, path } = await resolveRoot(rawPath, store);
  const config = await updateConfig(configFile, (c) => {
    const project = c.projects.find((p) => p.id === projectId);
    if (!project)
      throw new UnknownProjectError(`Unknown project: ${projectId}`);
    // The mapper reads only saved roots. Save also for a duplicate, so that rule
    // applies; a throw here leaves config.json unchanged.
    if (gitRoot) store.setRoot(clean, gitRoot);
    if (c.projects.some((p) => p.paths?.some((r) => key(r.path) === path)))
      throw new DuplicateRuleError(`Path is already a rule: ${path}`);
    project.paths = [...(project.paths ?? []), { path }];
    return c;
  });
  return { path, config };
}
