export const PELIS182_BASE_URL = "https://pelis182.net";
export const PELIS182_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_TIMEOUT_MS = 12_000;

export class Pelis182Error extends Error {
  readonly statusCode?: number;
  readonly url?: string;

  constructor(message: string, options?: { statusCode?: number; url?: string }) {
    super(message);
    this.name = "Pelis182Error";
    this.statusCode = options?.statusCode;
    this.url = options?.url;
  }
}

export interface Pelis182FetchOptions {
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
  return `${PELIS182_BASE_URL}${normalizedPath}`;
}

export async function pelis182Fetch(
  pathOrUrl: string,
  options?: Pelis182FetchOptions,
): Promise<string> {
  const targetUrl = buildTargetUrl(pathOrUrl);
  const fetchImpl = options?.fetchFn ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    "User-Agent": PELIS182_USER_AGENT,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "es-419,es;q=0.9",
    Referer: `${PELIS182_BASE_URL}/`,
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
      throw new Pelis182Error(`Pelis182 request failed with HTTP ${response.status}`, {
        statusCode: response.status,
        url: targetUrl,
      });
    }

    return await response.text();
  } catch (err) {
    if (err instanceof Pelis182Error) {
      throw err;
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new Pelis182Error(`Pelis182 request error: ${reason}`, { url: targetUrl });
  } finally {
    clearTimeout(timeoutId);
  }
}
