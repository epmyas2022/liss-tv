import { BROWSER_UA } from "@/utils/browser";
import {
  POSEIDONHD_BASE_URL,
  POSEIDONHD_PROVIDER_ID,
} from "@/strategies/poseidonhd/types";

const DEFAULT_TIMEOUT_MS = 10_000;
const NEXT_DATA_PATTERN =
  /<script\s+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i;
const PLAYER_VAR_URL_PATTERN = /var\s+url\s*=\s*['"]([^'"]+)['"]/i;
const PLAYER_LOCATION_PATTERN =
  /window\.location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/i;
const PLAYER_IFRAME_SRC_PATTERN = /<iframe[^>]+src=["']([^"']+)["']/i;

export class PoseidonHdError extends Error {
  public readonly statusCode?: number;

  constructor(message: string, statusCode?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = "PoseidonHdError";
    this.statusCode = statusCode;
  }
}

export interface PoseidonHdFetchOptions {
  fetchFn?: typeof fetch;
  referer?: string;
  timeoutMs?: number;
}

export async function poseidonHdFetch(
  pathOrUrl: string,
  options: PoseidonHdFetchOptions = {},
): Promise<string> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fullUrl = /^https?:\/\//i.test(pathOrUrl)
    ? pathOrUrl
    : new URL(pathOrUrl, POSEIDONHD_BASE_URL).href;

  let res: Response;
  try {
    res = await fetchFn(fullUrl, {
      headers: {
        "User-Agent": BROWSER_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
        ...(options.referer ? { Referer: options.referer } : {}),
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error: unknown) {
    throw new PoseidonHdError(
      `[${POSEIDONHD_PROVIDER_ID}] Network error fetching ${fullUrl}`,
      undefined,
      { cause: error },
    );
  }

  if (!res.ok) {
    throw new PoseidonHdError(
      `[${POSEIDONHD_PROVIDER_ID}] Upstream returned HTTP ${res.status} for ${fullUrl}`,
      res.status,
    );
  }

  return await res.text();
}

export function extractNextDataProps<T>(html: string): T | null {
  const match = html.match(NEXT_DATA_PATTERN);
  if (!match) return null;

  try {
    const parsed = JSON.parse(match[1]) as {
      props?: { pageProps?: T };
    };
    return parsed.props?.pageProps ?? null;
  } catch {
    return null;
  }
}

export function extractEmbedUrlFromPlayerHtml(html: string): string | null {
  const candidate =
    html.match(PLAYER_VAR_URL_PATTERN)?.[1] ??
    html.match(PLAYER_LOCATION_PATTERN)?.[1] ??
    html.match(PLAYER_IFRAME_SRC_PATTERN)?.[1];
  if (!candidate) return null;
  const trimmed = candidate.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

export async function resolvePoseidonPlayerUrl(
  playerUrl: string,
  options: PoseidonHdFetchOptions = {},
): Promise<string | null> {
  if (!/^https?:\/\//i.test(playerUrl)) {
    return null;
  }
  try {
    const html = await poseidonHdFetch(playerUrl, {
      fetchFn: options.fetchFn,
      referer: options.referer ?? `${POSEIDONHD_BASE_URL}/`,
      timeoutMs: options.timeoutMs ?? 8_000,
    });
    return extractEmbedUrlFromPlayerHtml(html);
  } catch {
    return null;
  }
}
