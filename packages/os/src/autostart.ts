import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, posix } from "node:path";
import { promisify } from "node:util";
import { configDir } from "./paths.js";

const NAME = "holk.service";

export interface AutostartOptions {
  platform?: NodeJS.Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  /** Gets the arguments after `systemctl --user`. */
  systemctl?: (args: string[]) => Promise<void>;
}

export interface Unit {
  path: string;
  text: string;
}

function unitPath(o: AutostartOptions): string | undefined {
  if ((o.platform ?? process.platform) !== "linux") return undefined;
  const config = posix.dirname(configDir({ ...o, platform: "linux" }));
  return posix.join(config, "systemd/user", NAME);
}

/** Escapes a value for a double-quoted string in a unit file. */
function quote(value: string): string {
  // a newline would add a line of its own to the unit file
  if (/\p{Cc}/u.test(value))
    throw new Error("autostart: control character in a path or variable");
  return value.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%");
}

// systemd expands $ in arguments, not in the program path or Environment=
const argument = (value: string) => quote(value).replaceAll("$", () => "$$");

/** Writes nothing. undefined if the platform is not Linux. */
export function planUnit(
  node: string,
  script: string,
  o: AutostartOptions = {},
): Unit | undefined {
  const path = unitPath(o);
  if (path === undefined) return undefined;
  const env = o.env ?? process.env;
  const environment = ["XDG_CONFIG_HOME", "XDG_DATA_HOME"]
    .map((name) =>
      env[name] ? `Environment="${name}=${quote(env[name])}"\n` : "",
    )
    .join("");
  const text = `[Unit]
Description=Holk
PartOf=graphical-session.target
After=graphical-session.target
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
ExecStart="${quote(node)}" "${argument(script)}" start
${environment}Restart=on-failure
RestartSec=5
KillMode=process

[Install]
WantedBy=graphical-session.target
`;
  return { path, text };
}

/** The unit on disk. undefined if there is none, or not Linux. */
export function findUnit(o: AutostartOptions = {}): Unit | undefined {
  const path = unitPath(o);
  if (path === undefined) return undefined;
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  // reading a FIFO would block
  if (!stat.isFile()) throw new Error(`autostart: ${path} is not a file`);
  return { path, text: readFileSync(path, "utf8") };
}

async function systemctl(o: AutostartOptions, ...args: string[]) {
  const run =
    o.systemctl ??
    (async (a: string[]) => {
      await promisify(execFile)("systemctl", ["--user", ...a], { env: o.env });
    });
  try {
    await run(args);
  } catch (e) {
    throw new Error(
      `autostart: systemctl --user ${args.join(" ")} failed: ${(e as Error).message}`,
      { cause: e },
    );
  }
}

/** Writes the file, then daemon-reload and enable holk.service. */
export async function installUnit(
  unit: Unit,
  o: AutostartOptions = {},
): Promise<void> {
  mkdirSync(dirname(unit.path), { recursive: true });
  const temp = `${unit.path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, unit.text, { flag: "wx", flush: true });
    renameSync(temp, unit.path);
  } finally {
    rmSync(temp, { force: true });
  }
  await systemctl(o, "daemon-reload");
  await systemctl(o, "enable", NAME);
}

/** restart holk.service */
export async function startUnit(o: AutostartOptions = {}): Promise<void> {
  await systemctl(o, "restart", NAME);
}

/** disable --now, delete the file, daemon-reload. Does nothing without a unit file. */
export async function removeUnit(o: AutostartOptions = {}): Promise<void> {
  const unit = findUnit(o);
  if (!unit) return;
  await systemctl(o, "disable", "--now", NAME);
  rmSync(unit.path, { force: true });
  await systemctl(o, "daemon-reload");
}
