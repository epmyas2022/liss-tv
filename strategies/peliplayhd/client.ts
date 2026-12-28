import {
  PELIPLAYHD_BASE_URL,
  PELIPLAYHD_FETCH_TIMEOUT_MS,
  PELIPLAYHD_PROVIDER_ID,
  type PeliplayhdFetchOptions,
} from "./types";

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export class PeliplayhdError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "PeliplayhdError";
    this.statusCode = statusCode;
  }
}

export async function peliplayhdFetch(
  pathOrUrl: string,
  options: PeliplayhdFetchOptions = {},
): Promise<string> {
  const fetchFn = options.fetchFn ?? fetch;
  const url =
    pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")
      ? pathOrUrl
      : `${PELIPLAYHD_BASE_URL}${pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`}`;

  let res: Response;
  try {
    res = await fetchFn(url, {
      method: options.method ?? "GET",
      body: options.body,
      headers: {
        "User-Agent": DESKTOP_USER_AGENT,
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
        Referer: options.referer ?? `${PELIPLAYHD_BASE_URL}/`,
        ...options.headers,
      },
      signal: AbortSignal.timeout(PELIPLAYHD_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    throw new PeliplayhdError(
      `[${PELIPLAYHD_PROVIDER_ID}] Network error fetching ${url}: ${String(err)}`,
    );
  }

  if (!res.ok) {
    throw new PeliplayhdError(
      `[${PELIPLAYHD_PROVIDER_ID}] HTTP ${res.status} fetching ${url}`,
      res.status,
    );
  }

  return res.text();
}
