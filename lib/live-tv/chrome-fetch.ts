import type { Impit as ImpitClient } from "impit";

const GLOBAL_IMPIT_SYMBOL = Symbol.for("liss-tv.impit-chrome-client");

interface GlobalWithImpit {
  [GLOBAL_IMPIT_SYMBOL]?: Promise<ImpitClient | null>;
}

async function getChromeImpitClient(): Promise<ImpitClient | null> {
  const g = globalThis as GlobalWithImpit;
  if (!g[GLOBAL_IMPIT_SYMBOL]) {
    g[GLOBAL_IMPIT_SYMBOL] = import("impit")
      .then(({ Impit }) => new Impit({ browser: "chrome", ignoreTlsErrors: true }))
      .catch((err: unknown) => {
        console.warn(
          "[live-tv] Failed to initialize impit Chrome TLS client, falling back to native fetch:",
          err instanceof Error ? err.message : String(err),
        );
        return null;
      });
  }
  return g[GLOBAL_IMPIT_SYMBOL];
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) {
    return out;
  }
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      out[key] = value;
    }
  }
  return out;
}

export async function chromeImpersonatedFetch(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const client = await getChromeImpitClient();
  if (!client) {
    return fetch(url, init);
  }

  const headers = normalizeHeaders(init.headers);
  const method = init.method?.toUpperCase() === "HEAD" ? "HEAD" : "GET";
  const res = await client.fetch(url, {
    method,
    headers,
    signal: init.signal ?? undefined,
  });

  return res as unknown as Response;
}
