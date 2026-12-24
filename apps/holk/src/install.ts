import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "@holk/daemon";
import type { Ctx } from "./cli.js";
import {
  type Hook,
  type HookChange,
  type Plan,
  planHooks,
  readSettings,
  writeSettings,
} from "./settings.js";

type Probe = "holk" | "other" | "free";

/** Who has the port. A service that accepts and does not answer is "other". */
async function probe(c: Ctx, port: number, timeout = 2000): Promise<Probe> {
  const signals = [AbortSignal.timeout(timeout)];
  if (c.signal) signals.push(c.signal);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/status`, {
      redirect: "manual",
      signal: AbortSignal.any(signals),
    });
    const body = (await res.json()) as { name?: unknown } | null;
    return res.ok && body?.name === "holk" ? "holk" : "other";
  } catch (e) {
    const cause = (e as Error).cause as NodeJS.ErrnoException | undefined;
    return cause?.code === "ECONNREFUSED" ? "free" : "other";
  }
}

/** false if the port does not become `wanted` in time. */
async function waitFor(c: Ctx, port: number, wanted: Probe): Promise<boolean> {
  const end = Date.now() + (c.waitMs ?? 10_000);
  for (let left = end - Date.now(); left > 0; left = end - Date.now()) {
    if (c.signal?.aborted) throw new Error("interrupted");
    if ((await probe(c, port, Math.min(left, 2000))) === wanted) return true;
    await sleep(100);
  }
  return false;
}

function plan(path: string, hook: Hook | undefined) {
  const current = readSettings(path);
  try {
    const hooks = planHooks(current, hook);
    return { current, ...hooks };
  } catch (e) {
    throw new Error(`${path}: ${(e as Error).message}`);
  }
}

function showHooks(c: Ctx, { removed, added }: Plan) {
  const lines = (sign: string, changes: HookChange[]) =>
    changes
      .map((h) => `${sign} ${h.event} ${JSON.stringify(h.hook)}\n`)
      .join("");
  c.out(
    `Claude Code hooks in ${c.settingsPath}:\n${lines("-", removed)}${lines("+", added)}`,
  );
}

/** Asks, then writes the settings. Throws without a yes, or if they changed. */
async function confirmAndWrite(c: Ctx, settings: ReturnType<typeof plan>) {
  const answer = await c.ask("Write these changes? [y/N] ");
  if (answer !== "y" && answer !== "yes") {
    const why =
      answer === undefined ? "No terminal to ask on" : "Not confirmed";
    throw new Error(`${why}, nothing written`);
  }

  // Also when there is nothing to write, so that the unit stays as it is.
  if (readSettings(c.settingsPath) !== settings.current) {
    throw new Error(`${c.settingsPath} changed, nothing written`);
  }
  if (settings.text !== undefined) {
    writeSettings(c.settingsPath, settings.current, settings.text);
  }
}

export async function uninstall(c: Ctx): Promise<number> {
  const settings = plan(c.settingsPath, undefined);
  const options = { env: c.env };
  const unit = c.autostart.findUnit(options);
  if (settings.text === undefined && !unit) {
    c.out("Nothing to remove\n");
    return 0;
  }
  if (settings.text !== undefined) showHooks(c, settings);
  if (unit) c.out(`\nsystemd unit to remove, ${unit.path}:\n${unit.text}`);

  await confirmAndWrite(c, settings);
  if (unit) await c.autostart.removeUnit(options);
  c.out("Removed. Config, data and tokens are kept\n");
  return 0;
}

export async function install(c: Ctx, configPath: string): Promise<number> {
  // Claude Code then reads another settings file.
  if (c.env.CLAUDE_CONFIG_DIR !== undefined) {
    throw new Error("CLAUDE_CONFIG_DIR is set. Unset it and run again");
  }
  const { port } = loadConfig(configPath);
  const settings = plan(c.settingsPath, {
    command: c.nodePath,
    args: [join(c.distDir, "hook.js"), String(port)],
  });
  const options = { env: c.env };
  const unit = c.autostart.planUnit(
    c.nodePath,
    join(c.distDir, "holk.js"),
    options,
  );
  // systemd rejects a program path with these.
  if (unit && /['"\\]/.test(c.nodePath)) {
    throw new Error(`systemd cannot run this Node path: ${c.nodePath}`);
  }
  const notHolk = `The service on port ${port} is not holk`;
  if ((await probe(c, port)) === "other") throw new Error(notHolk);

  if (settings.text === undefined) {
    c.out(`Claude Code hooks in ${c.settingsPath}: no change\n`);
  } else {
    showHooks(c, settings);
  }
  c.out(
    unit
      ? `\nsystemd unit ${unit.path}:\n${unit.text}`
      : "\nAutostart is not available on this platform. Start Holk with: holk start\n",
  );

  await confirmAndWrite(c, settings);
  if (!unit) return 0;

  await c.autostart.installUnit(unit, options);
  const running = await probe(c, port);
  if (running === "other") throw new Error(notHolk);
  if (running === "holk") {
    const res = await fetch(`http://127.0.0.1:${port}/api/shutdown`, {
      method: "POST",
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok || !(await waitFor(c, port, "free"))) {
      throw new Error(`The running holk on port ${port} did not stop`);
    }
  }
  await c.autostart.startUnit(options);
  if (!(await waitFor(c, port, "holk"))) {
    throw new Error(
      `holk does not answer on port ${port}. See: journalctl --user -u holk`,
    );
  }
  c.out(`holk is running on port ${port}\n`);
  return 0;
}
