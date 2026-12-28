import { RETROTVE_BASE_URL } from "./types";

const REQUEST_TIMEOUT_MS = 10_000;

export const RETROTVE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export class RetrotveError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "RetrotveError";
    this.statusCode = statusCode;
  }
}

export interface RetrotveFetchOptions {
  referer?: string;
  fetchFn?: typeof fetch;
}

export function normalizeProtocolRelativeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  return trimmed;
}

export async function retrotveFetch(
  endpointOrUrl: string,
  options?: RetrotveFetchOptions,
): Promise<string> {
  const fetchImpl = options?.fetchFn ?? fetch;
  const normalized = normalizeProtocolRelativeUrl(endpointOrUrl);
  const url = /^https?:\/\//i.test(normalized)
    ? normalized
    : `${RETROTVE_BASE_URL}${normalized.startsWith("/") ? "" : "/"}${normalized}`;

  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: {
        "User-Agent": RETROTVE_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-419,es;q=0.9",
        Referer: options?.referer ?? `${RETROTVE_BASE_URL}/`,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new RetrotveError(`[RetroTVE] Network error fetching ${url}: ${String(err)}`);
  }

  if (!res.ok) {
    throw new RetrotveError(
      `[RetroTVE] Request failed with status ${res.status}: ${url}`,
      res.status,
    );
  }

  return res.text();
}
