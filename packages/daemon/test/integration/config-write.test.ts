import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { updateConfig } from "../../src/config.js";

// A full disk: part of the text is stored, then the write throws.
const disk = vi.hoisted(() => ({ full: false, cut: 0 }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    writeFileSync: (file: number | string, text: string) => {
      if (!disk.full) return fs.writeFileSync(file, text);
      fs.writeFileSync(file, text.slice(0, 5));
      disk.cut++;
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    },
  };
});

it("a cut write leaves config.json unchanged and no temp file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "holk-short-"));
  const file = join(dir, "config.json");
  const before = JSON.stringify({ port: 3000 });
  writeFileSync(file, before);
  disk.full = true;
  try {
    await expect(updateConfig(file, (c) => c)).rejects.toThrow("disk full");
    expect(disk.cut).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(readdirSync(dir)).toEqual(["config.json"]);
  } finally {
    disk.full = false;
    rmSync(dir, { recursive: true, force: true });
  }
});
