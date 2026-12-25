import { type Config, type ProjectPath, updateConfig } from "./config.js";
import { readRemote } from "./folder.js";
import { ignoredKeys, mainRepoRoot, norm, pathKey } from "./projects.js";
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

/** Throws if the requested folder or the path to store is ignored. */
export function checkNotIgnored(
  config: Pick<Config, "ignoredPaths">,
  { clean, path }: { clean: string; path: string },
): void {
  const ignored = ignoredKeys(config.ignoredPaths);
  const hit = [clean, path].find((p) => ignored.has(pathKey(p)));
  if (hit !== undefined) {
    throw new DuplicateRuleError(`Path is ignored: ${hit}`);
  }
}

export async function assignPath(
  configFile: string,
  store: Pick<Store, "getRoot" | "setRoot">,
  rawPath: string,
  projectId: string,
) {
  const { clean, gitRoot, path } = await resolveRoot(rawPath, store);
  const { remote } = await readRemote(clean);
  let connectionId: string | null = null;
  let repo: string | null = null;
  const config = await updateConfig(configFile, (c) => {
    const project = c.projects.find((p) => p.id === projectId);
    if (!project)
      throw new UnknownProjectError(`Unknown project: ${projectId}`);
    checkNotIgnored(c, { clean, path });
    // The mapper reads only saved roots. Save also for a duplicate, so that rule
    // applies; a throw here leaves config.json unchanged.
    if (gitRoot) store.setRoot(clean, gitRoot);
    if (c.projects.some((p) => p.paths?.some((r) => key(r.path) === path)))
      throw new DuplicateRuleError(`Path is already a rule: ${path}`);
    const rule: ProjectPath = { path };
    if (remote && "organization" in remote) {
      const organization = remote.organization.toLowerCase();
      const match = c.clients
        .find((client) => client.id === project.clientId)
        ?.connections?.find(
          (n) => n.organization.toLowerCase() === organization,
        );
      if (match) {
        rule.connectionId = connectionId = match.id;
        rule.repo = repo = remote.repo;
      }
    }
    project.paths = [...(project.paths ?? []), rule];
    return c;
  });
  return { path, connectionId, repo, remote, config };
}
