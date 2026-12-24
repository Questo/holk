import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openUrl } from "./open-url.js";

describe.skipIf(process.platform === "win32")("openUrl", () => {
  let dir: string;
  // PATH holds only the temp dir, so no test can reach the real xdg-open.
  const options = () => ({ platform: "linux" as const, env: { PATH: dir } });
  const fake = (body: string) =>
    writeFileSync(join(dir, "xdg-open"), `#!/bin/sh\n${body}\n`, {
      mode: 0o755,
    });

  const read = (name: string) =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "holk-open-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("passes the URL to xdg-open as one argument, without a shell", async () => {
    fake(`printf '%s\\n' "$#" "$@" > '${dir}/args'`);
    const url = "https://example.com/pr/1?a=1&b=$(id);c='d'|e";
    openUrl(url, vi.fn(), options());
    await vi.waitFor(() =>
      expect(read("args")).toBe(`1\n${new URL(url).href}\n`),
    );
  });

  it("does not wait for the browser or keep Node alive", () => {
    fake(`/bin/sleep 3; echo done > '${dir}/done'`);
    const module = new URL("./open-url.ts", import.meta.url).href;
    const script = `import { openUrl } from ${JSON.stringify(module)};
      openUrl("https://example.com", () => {}, ${JSON.stringify(options())});`;
    execFileSync(process.execPath, ["--input-type=module", "-e", script]);
    expect(read("done")).toBe("");
  });

  it.each([
    "file:///etc/passwd",
    "javascript:alert(1)",
    "--help",
    "not a url",
    "",
  ])("runs nothing and warns for %j", async (url) => {
    fake(`echo ran > '${dir}/ran'`);
    const warn = vi.fn();
    openUrl(url, warn, options());
    expect(warn).toHaveBeenCalledOnce();
    await new Promise((r) => setTimeout(r, 100));
    expect(read("ran")).toBe("");
  });

  it.each([
    ["xdg-open is missing", undefined],
    ["xdg-open exits non-zero", "exit 3"],
    ["xdg-open is killed", "kill -9 $$"],
  ])("warns once when %s", async (_name, body) => {
    if (body) fake(body);
    const warn = vi.fn();
    openUrl("https://example.com", warn, options());
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 100));
    expect(warn).toHaveBeenCalledOnce();
  });

  it.skipIf(process.platform !== "linux")(
    "does not throw when spawn does",
    () => {
      fake("exit 0");
      const warn = vi.fn();
      // one argument over the Linux limit: spawn throws E2BIG synchronously
      const url = `https://example.com/${"a".repeat(200_000)}`;
      expect(() => openUrl(url, warn, options())).not.toThrow();
      expect(warn).toHaveBeenCalledOnce();
    },
  );

  it.each(["win32", "darwin"] as const)(
    "warns and runs nothing on %s",
    async (platform) => {
      fake(`echo ran > '${dir}/ran'`);
      const warn = vi.fn();
      openUrl("https://example.com", warn, { ...options(), platform });
      expect(warn).toHaveBeenCalledOnce();
      await new Promise((r) => setTimeout(r, 100));
      expect(read("ran")).toBe("");
    },
  );
});
