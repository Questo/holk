import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { resolveRoot } from "./assign.js";
import { gitEnv } from "./projects.js";
import type { Store } from "./store.js";

export type Remote =
  { host: string } | { host: string; organization: string; repo: string };

/** Null if git has no `origin` for the folder or cannot read it. */
function originUrl(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        "git",
        ["-C", path, "remote", "get-url", "origin"],
        { timeout: 5000, env: gitEnv() },
        // Never log err or stderr: they can hold the URL and its password.
        (err, stdout) => resolve(err ? null : stdout.trim()),
      );
    } catch {
      resolve(null);
    }
  });
}

// scp form, "user@host:path". A one-letter host is a Windows drive, "::" a remote helper.
const SCP = /^(?:[^@/]*@)?([^/:@]{2,}):(?!:)(.*)$/;

/** The host in lower case and the path, without user and password. */
function splitUrl(url: string): { host: string; path: string } | null {
  let host: string;
  let path: string;
  if (url.includes("://")) {
    try {
      const u = new URL(url);
      host = u.hostname;
      path = u.pathname;
      if (`${u.search}${u.hash}`.includes("@")) return null;
    } catch {
      return null;
    }
  } else {
    const m = SCP.exec(url);
    if (!m) return null;
    [, host, path] = m;
  }
  // An "@" after the host: a password with "/", "#" or "?", so `host` is part of it.
  if (path.includes("@")) return null;
  host = host.toLowerCase();
  return /^([a-z0-9._-]+|\[[0-9a-f:.]+\])$/.test(host) ? { host, path } : null;
}

export function parseRemote(url: string): Remote | null {
  const split = splitUrl(url);
  if (!split) return null;
  const { host, path } = split;
  let parts: string[];
  try {
    parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  let organization: string | undefined;
  let project: string | undefined;
  let repo: string | undefined;
  let rest: string[] = [];
  if (host === "ssh.dev.azure.com" || host === "vs-ssh.visualstudio.com") {
    let version: string | undefined;
    [version, organization, project, repo, ...rest] = parts;
    if (version !== "v3") return null;
  } else {
    if (host === "dev.azure.com") {
      organization = parts.shift();
    } else if (host.endsWith(".visualstudio.com")) {
      organization = host.slice(0, -".visualstudio.com".length);
      if (parts[0]?.toLowerCase() === "defaultcollection") parts.shift();
    } else {
      return { host };
    }
    // "_git/<repo>" is short for the repository named as its project.
    if (parts[0] === "_git") parts.unshift(parts[1]);
    let marker: string | undefined;
    [project, marker, repo, ...rest] = parts;
    if (marker !== "_git") return null;
  }
  // SPEC 10 form. A "/" from "%2F" would change what `repo` means.
  if (!organization || !/^[a-z0-9-]+$/i.test(organization)) return null;
  if (!project || !repo || rest.length > 0) return null;
  if (project.includes("/") || repo.includes("/")) return null;
  // The config rejects such a `repo`, so an assign must not try to store it.
  if ([project, repo].some((s) => ["", ".", ".."].includes(s.trim())))
    return null;
  return { host, organization, repo: `${project}/${repo}` };
}

export async function readRemote(
  dir: string,
): Promise<{ exists: boolean; remote: Remote | null }> {
  const exists = await stat(dir).then(
    (s) => s.isDirectory(),
    () => false,
  );
  const url = exists ? await originUrl(dir) : null;
  return { exists, remote: url === null ? null : parseRemote(url) };
}

export async function readFolder(
  rawPath: string,
  store: Pick<Store, "getRoot">,
) {
  const { clean, path } = await resolveRoot(rawPath, store);
  // On `clean`, not `path`: a submodule has its own origin.
  return { path, ...(await readRemote(clean)) };
}
