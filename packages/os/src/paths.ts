import { homedir } from "node:os";
import { posix, win32 } from "node:path";

export interface PathOptions {
  platform?: NodeJS.Platform;
  home?: string;
  env?: Record<string, string | undefined>;
}

function resolve(kind: "data" | "config", o: PathOptions): string {
  const {
    platform = process.platform,
    home = homedir(),
    env = process.env,
  } = o;
  if (platform === "win32") {
    const v = kind === "data" ? env.LOCALAPPDATA : env.APPDATA;
    const base =
      v && win32.isAbsolute(v)
        ? v
        : win32.join(home, "AppData", kind === "data" ? "Local" : "Roaming");
    return win32.join(base, "holk");
  }
  if (platform === "darwin")
    return posix.join(home, "Library", "Application Support", "holk");
  const xdg = env[kind === "data" ? "XDG_DATA_HOME" : "XDG_CONFIG_HOME"];
  if (xdg && posix.isAbsolute(xdg)) return posix.join(xdg, "holk");
  return posix.join(home, kind === "data" ? ".local/share" : ".config", "holk");
}

/** Computes the path only. Does not create it. */
export const dataDir = (o: PathOptions = {}): string => resolve("data", o);
export const configDir = (o: PathOptions = {}): string => resolve("config", o);
