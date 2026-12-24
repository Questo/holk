import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

export type WebFiles = ReadonlyMap<string, { type: string; body: Buffer }>;

/** Reads the folder and its subfolders into a map from URL path to file. */
export function readWebFiles(dir: string): WebFiles {
  const files = new Map<string, { type: string; body: Buffer }>();
  const walk = (folder: string, url: string) => {
    for (const e of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, e.name);
      // Symlinks and FIFOs are skipped. A read of a FIFO blocks the start.
      if (e.isDirectory()) walk(path, `${url}/${e.name}`);
      else if (e.isFile()) {
        files.set(`${url}/${e.name}`, {
          type: TYPES[extname(e.name)] ?? "application/octet-stream",
          body: readFileSync(path),
        });
      }
    }
  };
  try {
    walk(dir, "");
  } catch (err) {
    throw new Error(
      `Cannot read the web folder ${dir}: ${(err as Error).message}`,
    );
  }
  return files;
}
