import { LACARTOONS_BASE_URL, LACARTOONS_PROVIDER_NAME } from "./types";

export const LACARTOONS_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_TIMEOUT_MS = 10_000;

export class LacartoonsError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "LacartoonsError";
    this.statusCode = statusCode;
  }
}

export interface LacartoonsFetchOptions {
  fetchFn?: typeof fetch;
  referer?: string;
  timeoutMs?: number;
}

export async function lacartoonsFetch(
  pathOrUrl: string,
  options: LacartoonsFetchOptions = {},
): Promise<string> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = pathOrUrl.startsWith("http")
    ? pathOrUrl
    : `${LACARTOONS_BASE_URL}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;

  let res: Response;
  try {
    res = await fetchFn(url, {
      headers: {
        "User-Agent": LACARTOONS_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-419,es;q=0.9,en;q=0.8",
        Referer: options.referer ?? `${LACARTOONS_BASE_URL}/`,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new LacartoonsError(
      `[${LACARTOONS_PROVIDER_NAME}] Network error fetching ${url}: ${message}`,
    );
  }

  if (!res.ok) {
    throw new LacartoonsError(
      `[${LACARTOONS_PROVIDER_NAME}] Request failed with HTTP status ${res.status}: ${url}`,
      res.status,
    );
  }

  return await res.text();
}
