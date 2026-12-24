import type { Provider, ProviderFailure } from "@holk/shared";

const refused = (message: string): ProviderFailure => ({
  ok: false,
  reason: "refused",
  message,
});
const failed = (message: string): ProviderFailure => ({
  ok: false,
  reason: "failed",
  message,
});

// Retry-After is a number of seconds or an HTTP date.
function retryTime(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  const time = Number.isNaN(seconds)
    ? Date.parse(header)
    : Date.now() + seconds * 1000;
  return Number.isFinite(time) ? time : undefined;
}

const MAX_BODY_BYTES = 1024 * 1024;

// Like response.json(), but stops reading at the cap.
async function readJson(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Throwing inside the loop also cancels the stream.
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new Error("Response body too large");
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    if (ms <= 0) return resolve();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    // setTimeout fires at once above 2^31-1 ms.
    const timer = setTimeout(
      () => {
        signal.removeEventListener("abort", abort);
        resolve();
      },
      Math.min(ms, 2 ** 31 - 1),
    );
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function createAzureDevOps(
  organization: string,
  token: string,
  fetchFn: typeof fetch = fetch,
): Provider {
  const authorization = `Basic ${Buffer.from(`:${token}`).toString("base64")}`;
  let retryAt = 0;
  return {
    async check(signal) {
      if (!/^[a-z0-9-]+$/i.test(organization)) {
        return failed(
          "The organization name may only hold letters, digits and hyphens",
        );
      }
      const timeout = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      try {
        await sleep(retryAt - Date.now(), signal);
        timer = setTimeout(() => timeout.abort(), 60_000);
        const response = await fetchFn(
          `https://dev.azure.com/${organization}/_apis/connectionData`,
          {
            headers: { authorization },
            redirect: "manual",
            signal: AbortSignal.any([signal, timeout.signal]),
          },
        );
        retryAt = Math.max(
          retryAt,
          retryTime(response.headers.get("retry-after")) ?? 0,
        );
        const { status } = response;
        if (status !== 200) {
          await response.body?.cancel();
          const isRefused =
            status === 401 || status === 203 || (status >= 300 && status < 400);
          return isRefused
            ? refused(`Azure DevOps refused the token (HTTP ${status})`)
            : failed(`Azure DevOps answered HTTP ${status}`);
        }
        const body = (await readJson(response)) as {
          authenticatedUser?: { id?: unknown; providerDisplayName?: unknown };
        } | null;
        const user = body?.authenticatedUser;
        if (typeof user?.id !== "string") {
          return failed("Azure DevOps sent no user");
        }
        if (user.providerDisplayName === "Anonymous") {
          return refused("Azure DevOps did not accept the token");
        }
        return { ok: true };
      } catch {
        // The error text is dropped on purpose: it could quote the request headers.
        return failed("Azure DevOps request failed");
      } finally {
        clearTimeout(timer);
      }
    },
    poll: async () => ({
      ok: false,
      reason: "failed",
      message: "not implemented",
    }),
  };
}
