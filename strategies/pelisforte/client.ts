import { PELISFORTE_BASE_URL } from "./types";

const REQUEST_TIMEOUT_MS = 10_000;
const REDIRECT_TIMEOUT_MS = 6_000;

export const PELISFORTE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export class PelisforteError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "PelisforteError";
    this.statusCode = statusCode;
  }
}

export interface PelisforteFetchOptions {
  fetchFn?: typeof fetch;
  referer?: string;
  method?: "GET" | "POST";
  body?: URLSearchParams;
  headers?: Record<string, string>;
}

export async function pelisforteFetch(
  endpointOrUrl: string,
  options?: PelisforteFetchOptions,
): Promise<string> {
  const fetchImpl = options?.fetchFn ?? fetch;
  const url = endpointOrUrl.startsWith("http")
    ? endpointOrUrl
    : `${PELISFORTE_BASE_URL}${endpointOrUrl.startsWith("/") ? "" : "/"}${endpointOrUrl}`;

  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: options?.method ?? "GET",
      headers: {
        "User-Agent": PELISFORTE_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
        Referer: options?.referer ?? `${PELISFORTE_BASE_URL}/`,
        ...(options?.headers ?? {}),
      },
      ...(options?.body ? { body: options.body } : {}),
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new PelisforteError(`[PelisForte] Network error fetching ${url}: ${String(err)}`);
  }

  if (!res.ok) {
    throw new PelisforteError(
      `[PelisForte] Request failed with status ${res.status}: ${url}`,
      res.status,
    );
  }

  return res.text();
}

export async function resolveMp4NuRedirect(
  iframeUrl: string,
  pageReferer: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const trimmed = iframeUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!parsed.hostname.toLowerCase().includes("mp4.nu")) {
    return trimmed;
  }

  const hash = parsed.searchParams.get("h");
  if (!hash) return null;

  const redirectEndpoint = `${parsed.origin}/r.php?h=${encodeURIComponent(hash)}`;
  try {
    const res = await fetchFn(redirectEndpoint, {
      headers: {
        "User-Agent": PELISFORTE_USER_AGENT,
        Referer: trimmed || pageReferer,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(REDIRECT_TIMEOUT_MS),
    });

    const location = res.headers.get("location")?.trim();
    if (location && (location.startsWith("http://") || location.startsWith("https://"))) {
      return location;
    }

    if (res.url && res.url !== redirectEndpoint && !res.url.includes("mp4.nu")) {
      return res.url;
    }
  } catch (err) {
    console.warn(`[PelisForte] Failed resolving mp4.nu redirect for ${trimmed}:`, err);
  }

  return null;
}
