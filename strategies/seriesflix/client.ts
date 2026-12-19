import { SERIESFLIX_BASE_URL } from "./types";

const REQUEST_TIMEOUT_MS = 10_000;

export const SERIESFLIX_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export class SeriesflixError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "SeriesflixError";
    this.statusCode = statusCode;
  }
}

export interface SeriesflixFetchOptions {
  fetchFn?: typeof fetch;
  referer?: string;
}

export async function seriesflixFetch(
  endpointOrUrl: string,
  options?: SeriesflixFetchOptions,
): Promise<string> {
  const fetchImpl = options?.fetchFn ?? fetch;
  const url = endpointOrUrl.startsWith("http")
    ? endpointOrUrl
    : `${SERIESFLIX_BASE_URL}${endpointOrUrl.startsWith("/") ? "" : "/"}${endpointOrUrl}`;

  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: {
        "User-Agent": SERIESFLIX_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
        Referer: options?.referer ?? `${SERIESFLIX_BASE_URL}/`,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new SeriesflixError(`[SeriesFlix] Network error fetching ${url}: ${String(err)}`);
  }

  if (!res.ok) {
    throw new SeriesflixError(
      `[SeriesFlix] Request failed with status ${res.status}: ${url}`,
      res.status,
    );
  }

  return res.text();
}
