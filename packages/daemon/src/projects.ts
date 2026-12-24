import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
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
const covers = (rule: string, p: string) =>
  p === rule || p.startsWith(`${rule}/`);

export function createProjectMapper(
  config: Pick<Config, "projects">,
  rootOf: (cwd: string) => string | null,
): (cwd: string) => { projectId: string; clientId: string } | null {
  const rules: { rule: string; projectId: string; clientId: string }[] = [];
  for (const pr of config.projects) {
    for (const { path } of pr.paths ?? []) {
      if (!isAbsolute(path)) continue;
      rules.push({
        rule: norm(path),
        projectId: pr.id,
        clientId: pr.clientId,
      });
    }
  }
  return (cwd) => {
    const targets = [cwd, rootOf(norm(cwd))]
      .filter((t) => t !== null)
      .map(norm);
    let best: { len: number; projectId: string; clientId: string } | null =
      null;
    for (const r of rules) {
      if (
        targets.some((t) => covers(r.rule, t)) &&
        (!best || r.rule.length > best.len)
      )
        best = {
          len: r.rule.length,
          projectId: r.projectId,
          clientId: r.clientId,
        };
    }
    return best && { projectId: best.projectId, clientId: best.clientId };
  };
}
