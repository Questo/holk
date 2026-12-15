import { defineConfig } from "rolldown";

// Two separate builds so the bundles share no chunks. Only @holk/* is inlined.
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
]);
