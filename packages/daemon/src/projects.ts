import { execFile } from "node:child_process";
import { isAbsolute, normalize } from "node:path";
import type { Config } from "./config.js";
import type { Store } from "./store.js";

// Inherited GIT_DIR and friends override -C.
export function gitEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
  );
}

export function mainRepoRoot(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!isAbsolute(path)) return resolve(null);
    try {
      execFile(
        "git",
        ["-C", path, "worktree", "list", "--porcelain"],
        { timeout: 5000, env: gitEnv() },
        (err, stdout) => {
          // The first entry is the main repository.
          // shortcut: a submodule gives <super>/.git/modules/<name>, fix when the SPEC defines submodule roots.
          // shortcut: no -z (needs git 2.36), so a path with a newline fails to parse.
          const first = err ? "" : stdout.split("\n")[0];
          // git prints an empty path for a repository at the filesystem root.
          resolve(first.startsWith("worktree ") ? first.slice(9) || "/" : null);
        },
      );
    } catch {
      resolve(null);
    }
  });
}

export function createRootSaver(
  store: Pick<Store, "setRoot">,
  lookup: typeof mainRepoRoot = mainRepoRoot,
): (path: string) => Promise<void> {
  const seen = new Map<string, Promise<void>>();
  return (raw) => {
    const path = norm(raw);
    if (!isAbsolute(path)) return Promise.resolve();
    let p = seen.get(path);
    if (!p) {
      p = lookup(path)
        .then((root) => {
          if (root) store.setRoot(path, root);
        })
        .catch(() => {
          seen.delete(path);
        });
      seen.set(path, p);
    }
    return p;
  };
}

// Not a regex: /\/+$/ is quadratic on a long run of slashes that is not at the end.
export const norm = (p: string) => {
  let end = p.length;
  while (p[end - 1] === "/") end--;
  return p.slice(0, end);
};
/** The form in which absolute ignored paths and rules compare. The root stays "/". */
export const pathKey = (p: string) => norm(normalize(p)) || "/";

/** The keys of the ignored paths that have an effect. */
export const ignoredKeys = (paths: string[]) =>
  new Set(paths.filter((p) => isAbsolute(p)).map(pathKey));

const covers = (rule: string, p: string) =>
  p === rule || p.startsWith(`${rule}/`);

type Hit =
  | { projectId: string; clientId: string }
  | { projectId: null; clientId: null; ignored: true };

export function createProjectMapper(
  config: Pick<Config, "projects"> & Partial<Pick<Config, "ignoredPaths">>,
  rootOf: (cwd: string) => string | null,
): (cwd: string) => Hit | null {
  const rules: { rule: string; hit: Hit }[] = [];
  for (const pr of config.projects) {
    for (const { path } of pr.paths ?? []) {
      if (!isAbsolute(path)) continue;
      const hit = { projectId: pr.id, clientId: pr.clientId };
      rules.push({ rule: norm(normalize(path)), hit });
    }
  }
  for (const path of config.ignoredPaths ?? []) {
    if (!isAbsolute(path)) continue;
    const hit = { projectId: null, clientId: null, ignored: true as const };
    rules.push({ rule: norm(normalize(path)), hit });
  }
  return (cwd) => {
    const targets = [cwd, rootOf(norm(cwd))]
      .filter((t) => t !== null)
      .map(norm);
    let best: (typeof rules)[number] | null = null;
    for (const r of rules) {
      if (
        targets.some((t) => covers(r.rule, t)) &&
        (!best || r.rule.length > best.rule.length)
      )
        best = r;
    }
    return best && { ...best.hit };
  };
}
