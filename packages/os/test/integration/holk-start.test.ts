// `holk start` from the built bundle: the only check of the wiring in
// apps/holk/src/index.ts. Private bus and keyring, stubbed fetch. Needs `pnpm build`.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getToken } from "../../src/index.js";

const bundle = fileURLToPath(
  new URL("../../../../apps/holk/dist/holk.js", import.meta.url),
);
const missing = ["gnome-keyring-daemon", "dbus-daemon"].some(
  (command) => spawnSync(command, ["--version"]).error !== undefined,
);
const STUB = `data:text/javascript,${encodeURIComponent(`
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("http://127.0.0.1:")) return real(url, init);
  if (!String(url).startsWith("https://dev.azure.com/")) throw new Error("unexpected fetch: " + url);
  process.stdout.write("STUB " + url + "\\n");
  return Response.json({ authenticatedUser: { id: "1", providerDisplayName: "Ada" } });
};`)}`;

describe.skipIf(missing || process.platform !== "linux")(
  "holk start from the bundle",
  () => {
    let dir = "";
    let address = "";
    let port = 0;
    let log = "";
    // Listens from spawn, so a 'close' that already happened is not missed.
    const children = new Map<ChildProcess, Promise<unknown[]>>();

    const start = (command: string, args: string[], env: object) => {
      const child = spawn(command, args, {
        env: { PATH: process.env.PATH, ...env },
      });
      children.set(child, once(child, "close"));
      return child;
    };

    beforeAll(() => {
      if (!existsSync(bundle))
        throw new Error(
          "apps/holk/dist/holk.js is missing. Run pnpm build first.",
        );
    });

    beforeEach(async () => {
      log = "";
      dir = mkdtempSync(join(tmpdir(), "holk-start-it-"));
      for (const name of ["home", "data", "run", "config", "config/holk"]) {
        mkdirSync(join(dir, name), { mode: 0o700 });
      }
      const config = join(dir, "bus.conf");
      // No service directories, so the bus cannot start a real keyring.
      writeFileSync(
        config,
        `<busconfig><type>session</type><listen>unix:path=${join(dir, "bus")}</listen>
<auth>EXTERNAL</auth><policy context="default"><allow own="*"/>
<allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/>
</policy></busconfig>`,
      );
      const bus = start(
        "dbus-daemon",
        [`--config-file=${config}`, "--nofork", "--print-address"],
        { HOME: join(dir, "home") },
      );
      const [line] = await once(bus.stdout as NodeJS.ReadableStream, "data");
      address = String(line).trim();
      port = await new Promise<number>((res) => {
        const s = createServer().listen(0, "127.0.0.1", () => {
          const p = (s.address() as { port: number }).port;
          s.close(() => res(p));
        });
      });
      writeFileSync(
        join(dir, "config", "holk", "config.json"),
        JSON.stringify({ port }),
      );
    });

    afterEach(async () => {
      chmodSync(join(dir, "config", "holk"), 0o700);
      for (const [child, closed] of [...children].reverse()) {
        child.kill();
        await closed;
      }
      children.clear();
      rmSync(dir, { recursive: true, force: true });
    });

    const holk = async (bus: string) => {
      const child = start(
        process.execPath,
        ["--import", STUB, bundle, "start"],
        {
          HOME: join(dir, "home"),
          XDG_CONFIG_HOME: join(dir, "config"),
          XDG_DATA_HOME: join(dir, "data"),
          XDG_RUNTIME_DIR: join(dir, "run"),
          DBUS_SESSION_BUS_ADDRESS: bus,
        },
      );
      child.stdout?.on("data", (d) => {
        log += d;
      });
      child.stderr?.on("data", (d) => {
        log += d;
      });
      await vi.waitFor(() => expect(log).toContain("listening"), 5000);
      return child;
    };

    const post = async (id: string, token: string) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/config`, {
        method: "POST",
        body: JSON.stringify({
          client: {
            id: `c-${id}`,
            name: `C ${id}`,
            connections: [
              {
                id,
                provider: "azure-devops",
                organization: `org-${id}`,
                token,
              },
            ],
          },
        }),
      });
      return res.status;
    };
    const file = () =>
      readFileSync(join(dir, "config", "holk", "config.json"), "utf8");

    it("sets and deletes in the keyring and checks with Azure DevOps", async () => {
      const keyring = start(
        "gnome-keyring-daemon",
        ["--foreground", "--components=secrets", "--unlock"],
        {
          HOME: join(dir, "home"),
          XDG_DATA_HOME: join(dir, "data"),
          XDG_RUNTIME_DIR: join(dir, "run"),
          DBUS_SESSION_BUS_ADDRESS: address,
          DBUS_SYSTEM_BUS_ADDRESS: address,
        },
      );
      keyring.stdin?.end("throwaway");
      const env = { DBUS_SESSION_BUS_ADDRESS: address };
      await vi.waitFor(() => getToken("none", { env }), 5000);
      const child = await holk(address);

      expect(await post("n1", "s3cret-1")).toBe(204);
      expect(await getToken("n1", { env })).toBe("s3cret-1");
      await vi.waitFor(() =>
        expect(log).toContain(
          "STUB https://dev.azure.com/org-n1/_apis/connectionData",
        ),
      );

      // Root ignores the read-only mode, so the write would not fail.
      if (process.getuid?.() !== 0) {
        // The file write fails after the save, so the daemon deletes the token.
        chmodSync(join(dir, "config", "holk"), 0o500);
        expect(await post("n2", "s3cret-2")).toBeGreaterThanOrEqual(500);
        expect(await getToken("n2", { env })).toBeUndefined();
      }

      child.kill("SIGTERM");
      expect((await children.get(child))?.[0]).toBe(0);
      expect(log + file()).not.toContain("s3cret");
    }, 20_000);

    it("runs without a keyring, and a token save gives 503", async () => {
      const child = await holk(`unix:path=${join(dir, "missing")}`);
      const before = file();
      expect(await post("n1", "s3cret-3")).toBe(503);
      expect(file()).toBe(before);
      expect(child.exitCode).toBeNull();
      child.kill("SIGTERM");
      expect((await children.get(child))?.[0]).toBe(0);
      expect(log).not.toContain("s3cret");
    }, 20_000);
  },
);
