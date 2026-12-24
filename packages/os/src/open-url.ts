import { spawn } from "node:child_process";

export interface OpenUrlOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
}

export function openUrl(
  url: string,
  warn: (message: string) => void,
  o: OpenUrlOptions = {},
): void {
  if ((o.platform ?? process.platform) !== "linux") {
    warn("open url: only Linux is supported");
    return;
  }
  const parsed = URL.parse(url);
  if (parsed?.protocol !== "http:" && parsed?.protocol !== "https:") {
    // the URL is not logged: it can hold a token
    warn("open url: not an http or https URL");
    return;
  }
  let failed = false;
  const fail = (reason: string) => {
    if (!failed) warn(`open url: ${reason}`);
    failed = true;
  };
  try {
    // detached: a Ctrl-C on the daemon must not close the browser
    spawn("xdg-open", [parsed.href], {
      env: o.env,
      stdio: "ignore",
      detached: true,
    })
      .on("error", (e: NodeJS.ErrnoException) => fail(`xdg-open: ${e.code}`))
      .on("exit", (code, signal) => {
        if (code !== 0) fail(`xdg-open exited with ${signal ?? code}`);
      })
      .unref();
  } catch (e) {
    fail(`xdg-open: ${(e as NodeJS.ErrnoException).code}`);
  }
}
