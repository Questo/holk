import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "{packages,apps}/*/src/**/*.test.ts",
      "{packages,apps}/*/test/integration/**/*.test.ts",
      "tests/**/*.test.ts",
    ],
    setupFiles: ["./tests/setup.ts"],
    passWithNoTests: true,
  },
});
