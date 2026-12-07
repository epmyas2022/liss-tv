export const CINEHDPLUS_BASE_URL = "https://cinehdplus.stream";
export const CINEHDPLUS_IMG_BASE_URL = "https://img.cinehdplus.stream";
export const CINEHDPLUS_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_TIMEOUT_MS = 12_000;

export class CineHdPlusError extends Error {
  readonly statusCode?: number;
  readonly url?: string;

  constructor(message: string, options?: { statusCode?: number; url?: string }) {
    super(message);
    this.name = "CineHdPlusError";
    this.statusCode = options?.statusCode;
    this.url = options?.url;
  }
}

export interface CineHdPlusFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

function buildTargetUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  const normalizedPath = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
  return `${CINEHDPLUS_BASE_URL}${normalizedPath}`;
}

export async function cineHdPlusFetch(
  pathOrUrl: string,
  options?: CineHdPlusFetchOptions,
): Promise<string> {
  const targetUrl = buildTargetUrl(pathOrUrl);
  const fetchImpl = options?.fetchFn ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    "User-Agent": CINEHDPLUS_USER_AGENT,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "es-419,es;q=0.9",
    Referer: `${CINEHDPLUS_BASE_URL}/`,
    ...(options?.headers ?? {}),
  };

  try {
    const response = await fetchImpl(targetUrl, {
      method: options?.method ?? "GET",
      headers,
      body: options?.body,
      redirect: "follow",
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new CineHdPlusError(
        `CineHDPlus request failed with HTTP ${response.status}`,
        { statusCode: response.status, url: targetUrl },
      );
    }

    return await response.text();
  } catch (err) {
    if (err instanceof CineHdPlusError) {
      throw err;
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new CineHdPlusError(`CineHDPlus request error: ${reason}`, {
      url: targetUrl,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}
