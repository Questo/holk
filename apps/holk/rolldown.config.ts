import { cpSync, rmSync } from "node:fs";
import { defineConfig, type RolldownOptions } from "rolldown";

// Separate builds so the bundles share no chunks. Only @holk/* is inlined in node.
const base = { platform: "node", external: [/^(?!@holk\/|\.|\/)/] } as const;

// The browser cannot resolve bare imports, so these inline everything.
const web = (name: string): RolldownOptions => ({
  platform: "browser",
  input: `../../packages/web/dist/${name}.js`,
  output: {
    file: `dist/web/${name}.js`,
    format: "esm",
    codeSplitting: false,
  },
  // Else an unresolved import ships as a bare one, with only a warning.
  onLog(level, log, handler) {
    if (log.code === "UNRESOLVED_IMPORT") throw new Error(log.message);
    handler(level, log);
  },
});

export default defineConfig([
  {
    ...base,
    input: "dist/index.js",
    output: { file: "dist/holk.js", format: "esm" },
  },
  {
    ...base,
    input: "../../packages/hook/dist/index.js",
    output: { file: "dist/hook.js", format: "esm" },
  },
  {
    ...web("clients"),
    plugins: [
      {
        name: "web-static",
        buildStart() {
          rmSync("dist/web", { recursive: true, force: true });
          cpSync("../../packages/web/static", "dist/web", { recursive: true });
        },
      },
    ],
  },
  // After clients.js, whose build empties dist/web.
  web("dashboard"),
  web("trends"),
]);
