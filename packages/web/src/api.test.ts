import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  assignPath,
  getConfig,
  getNews,
  getSessions,
  getUsage,
  markRead,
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

  it("reads the usage rows", async () => {
    const fixture =
      '{"rows":[{"clientId":"acme","projectId":"shop","ticket":"KH-77","input":1000,"output":200,"cacheWrite":0,"cacheRead":0,"cost":0.12,"unpricedModels":[],"activeMs":60000},{"clientId":null,"projectId":null,"ticket":null,"input":5,"output":5,"cacheWrite":0,"cacheRead":0,"cost":null,"unpricedModels":["x"],"activeMs":0}]}';
    const fetch = reply(fixture);
    await expect(getUsage(0, "ticket")).resolves.toEqual(
      JSON.parse(fixture).rows,
    );
    expect(fetch).toHaveBeenCalledWith(
      "/api/usage?from=0&groupBy=ticket",
      undefined,
    );
  });

  it("reads the usage rows up to a time", async () => {
    const fetch = reply('{"rows":[]}');
    await getUsage(1, "client", 2);
    expect(fetch).toHaveBeenCalledWith(
      "/api/usage?from=1&groupBy=client&to=2",
      undefined,
    );
  });

  it("posts an assignment", async () => {
    const answer = {
      path: "/a",
      projectId: "shop",
      connectionId: null,
      repo: null,
      remote: null,
    };
    const fetch = reply(JSON.stringify(answer));
    await expect(assignPath("/a", "shop")).resolves.toEqual(answer);
    expect(fetch).toHaveBeenCalledWith("/api/assign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"path":"/a","projectId":"shop"}',
    });
  });

  it("reads the news", async () => {
    const fixture =
      '{"items":[{"id":"n1","kind":"pr.vote","time":5,"title":"Fix","author":"Ann","url":"https://dev.azure.com/a","repo":"o/p/r","clientId":"acme","projectId":"shop","read":false,"vote":"approved"}],"failedRepos":["o/p/x"]}';
    const fetch = reply(fixture);
    await expect(getNews()).resolves.toEqual(JSON.parse(fixture));
    expect(fetch).toHaveBeenCalledWith("/api/news", undefined);
  });

  it("posts the id of a read item", async () => {
    const fetch = reply(null, 204);
    await expect(markRead("n1")).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith("/api/read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"id":"n1"}',
    });
  });

  it.each([400, 409])("throws the daemon's error on %d", async (status) => {
    reply('{"error":"path twice"}', status);
    await expect(assignPath("/a", "shop")).rejects.toEqual(
      expect.objectContaining({
        name: "ApiError",
        status,
        message: "path twice",
      }),
    );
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

  it.each([
    ["getNews", () => getNews()],
    ["markRead", () => markRead("n1")],
  ])("%s rejects for an error reply and a silent daemon", async (_, call) => {
    reply('{"error":"bad id"}', 400);
    await expect(call()).rejects.toEqual(error(400, "bad id"));
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    await expect(call()).rejects.toEqual(error(0, "fetch failed"));
  });

  it("rejects a 200 reply that is not JSON", async () => {
    reply("<html>");
    await expect(getConfig()).rejects.toEqual(error(200, "Invalid reply"));
  });
});
