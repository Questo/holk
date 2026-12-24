import { cpSync, rmSync } from "node:fs";
import { defineConfig } from "rolldown";

// Separate builds so the bundles share no chunks. Only @holk/* is inlined in node.
const base = { platform: "node", external: [/^(?!@holk\/|\.|\/)/] } as const;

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
  // The browser cannot resolve bare imports, so this one inlines everything.
  {
    platform: "browser",
    input: "../../packages/web/dist/clients.js",
    output: { file: "dist/web/clients.js", format: "esm" },
    // Else an unresolved import ships as a bare one, with only a warning.
    onLog(level, log, handler) {
      if (log.code === "UNRESOLVED_IMPORT") throw new Error(log.message);
      handler(level, log);
    },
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
]);
