import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openUrl } from "../../src/index.js";

describe.skipIf(process.platform !== "linux")("openUrl integration", () => {
  let dir = "";
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("uses the real platform and PATH by default", async () => {
    dir = mkdtempSync(join(tmpdir(), "holk-open-int-"));
    const out = join(dir, "args");
    writeFileSync(
      join(dir, "xdg-open"),
      `#!/bin/sh\nprintf '%s\\n' "$#" "$@" > '${out}'\n`,
      { mode: 0o755 },
    );
    // PATH holds only the temp dir, so the real xdg-open is out of reach
    vi.stubEnv("PATH", dir);
    const warn = vi.fn();
    openUrl("http://127.0.0.1:4100/a b", warn);
    await vi.waitFor(() =>
      expect(existsSync(out) && readFileSync(out, "utf8")).toBe(
        "1\nhttp://127.0.0.1:4100/a%20b\n",
      ),
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
