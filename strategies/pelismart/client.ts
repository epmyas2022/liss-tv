export const PELISMART_BASE_URL = "https://pelismart.mov";

export class PelismartError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "PelismartError";
    this.status = status;
  }
}

const DEFAULT_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: `${PELISMART_BASE_URL}/`,
  "Accept-Language": "es-MX,es;q=0.9",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

export async function pelismartFetch(
  endpointOrUrl: string,
  options: RequestInit = {},
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const url = endpointOrUrl.startsWith("http")
    ? endpointOrUrl
    : `${PELISMART_BASE_URL}${endpointOrUrl.startsWith("/") ? "" : "/"}${endpointOrUrl}`;

  const res = await fetchFn(url, {
    ...options,
    headers: {
      ...DEFAULT_HEADERS,
      ...(options.headers as Record<string, string> | undefined),
    },
  });

  if (!res.ok) {
    throw new PelismartError(
      `[Pelismart] Request failed with status ${res.status}: ${url}`,
      res.status,
    );
  }

  return res;
}
