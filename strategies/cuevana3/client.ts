import { BROWSER_UA } from "@/utils/browser";
import { CUEVANA3_BASE_URL, CUEVANA3_PROVIDER_ID } from "./types";

const DEFAULT_TIMEOUT_MS = 10_000;
const PLAYER_TIMEOUT_MS = 8_000;
const NEXT_DATA_PATTERN =
  /<script\s+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i;
const PLAYER_VAR_URL_PATTERN = /var\s+url\s*=\s*['"]([^'"]+)['"]/i;
const PLAYER_LOCATION_PATTERN =
  /window\.location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/i;
const PLAYER_IFRAME_SRC_PATTERN = /<iframe[^>]+src=["']([^"']+)["']/i;

export class Cuevana3Error extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = "Cuevana3Error";
    this.statusCode = statusCode;
  }
}

export interface Cuevana3FetchOptions {
  fetchFn?: typeof fetch;
  referer?: string;
  timeoutMs?: number;
}

export async function cuevana3Fetch(
  pathOrUrl: string,
  options: Cuevana3FetchOptions = {},
): Promise<string> {
  const fetchFn = options.fetchFn ?? fetch;
  const fullUrl = /^https?:\/\//i.test(pathOrUrl)
    ? pathOrUrl
    : new URL(pathOrUrl, CUEVANA3_BASE_URL).href;

  let res: Response;
  try {
    res = await fetchFn(fullUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
        ...(options.referer ? { Referer: options.referer } : {}),
      },
      redirect: "follow",
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    throw new Cuevana3Error(
      `[${CUEVANA3_PROVIDER_ID}] Network error fetching ${fullUrl}`,
      undefined,
      { cause: error },
    );
  }

  if (!res.ok) {
    throw new Cuevana3Error(
      `[${CUEVANA3_PROVIDER_ID}] Upstream returned HTTP ${res.status} for ${fullUrl}`,
      res.status,
    );
  }

  return await res.text();
}

export function extractCuevana3NextData<T>(html: string): T | null {
  const match = html.match(NEXT_DATA_PATTERN);
  if (!match) return null;

  try {
    const parsed = JSON.parse(match[1]) as { props?: { pageProps?: T } };
    return parsed.props?.pageProps ?? null;
  } catch {
    return null;
  }
}

function extractEmbedUrlFromPlayerHtml(html: string): string | null {
  const candidate =
    html.match(PLAYER_VAR_URL_PATTERN)?.[1] ??
    html.match(PLAYER_LOCATION_PATTERN)?.[1] ??
    html.match(PLAYER_IFRAME_SRC_PATTERN)?.[1];
  const trimmed = candidate?.trim();
  return trimmed && /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

export async function resolveCuevana3PlayerUrl(
  playerUrl: string,
  referer: string,
  fetchFn?: typeof fetch,
): Promise<string | null> {
  if (!/^https?:\/\//i.test(playerUrl)) return null;

  try {
    const html = await cuevana3Fetch(playerUrl, {
      fetchFn,
      referer,
      timeoutMs: PLAYER_TIMEOUT_MS,
    });
    return extractEmbedUrlFromPlayerHtml(html);
  } catch (error: unknown) {
    if (error instanceof Cuevana3Error) return null;
    throw error;
  }
}
