import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  getConfig,
  getSessions,
  readFolder,
  saveConfig,
} from "./api.js";

function reply(body: string | null, status = 200, statusText = "") {
  const fetch = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(body, { status, statusText }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("requests", () => {
  it("reads the config", async () => {
    const fetch = reply('{"mascot":true,"clients":[],"projects":[]}');
    await expect(getConfig()).resolves.toEqual({
      mascot: true,
      clients: [],
      projects: [],
    });
    expect(fetch).toHaveBeenCalledWith("/api/config", undefined);
  });

  it("reads the sessions from a time", async () => {
    const fetch = reply('{"sessions":[{"id":"s1"}]}');
    await expect(getSessions(5)).resolves.toEqual([{ id: "s1" }]);
    expect(fetch).toHaveBeenCalledWith("/api/sessions?from=5", undefined);
  });

  it("posts a folder path", async () => {
    const fetch = reply('{"path":"/a","exists":true,"remote":null}');
    await expect(readFolder("~/a")).resolves.toEqual({
      path: "/a",
      exists: true,
      remote: null,
    });
    expect(fetch).toHaveBeenCalledWith("/api/folder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"path":"~/a"}',
    });
  });

  it("posts the save body and resolves on 204", async () => {
    const fetch = reply(null, 204);
    await expect(saveConfig({ mascot: false })).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith("/api/config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"mascot":false}',
    });
  });
});

describe("errors", () => {
  const error = (status: number, message: string) =>
    expect.objectContaining({ name: "ApiError", status, message });

  it("rejects with the error field", async () => {
    reply('{"error":"path twice"}', 409, "Conflict");
    const failed = saveConfig({});
    await expect(failed).rejects.toBeInstanceOf(ApiError);
    await expect(failed).rejects.toEqual(error(409, "path twice"));
  });

  it.each(["<html>", "null", "{}", ""])(
    "rejects with the status text for the body %j",
    async (body) => {
      reply(body, 500, "Internal Server Error");
      await expect(getConfig()).rejects.toEqual(
        error(500, "Internal Server Error"),
      );
    },
  );

  it("rejects with status 0 when fetch fails", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    await expect(getConfig()).rejects.toEqual(error(0, "fetch failed"));
  });

  it("rejects a 200 reply that is not JSON", async () => {
    reply("<html>");
    await expect(getConfig()).rejects.toEqual(error(200, "Invalid reply"));
  });
});
