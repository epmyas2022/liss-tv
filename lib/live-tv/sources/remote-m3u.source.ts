import { LivePlaylistError, type PlaylistConfigEntry } from "@/lib/live-tv/types";
import type { PlaylistSourceStrategy } from "@/lib/live-tv/sources/types";
import { BROWSER_UA } from "@/utils/browser";

const HTTP_PROTOCOL_PATTERN = /^https?:\/\//i;
const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_CACHE_TTL_MS = 300_000;

interface CacheItem {
  text: string;
  expiresAt: number;
}

export interface RemoteM3uSourceOptions {
  fetchFn?: typeof fetch;
  ttlMs?: number;
  timeoutMs?: number;
  nowFn?: () => number;
}

function resolveDefaultTtlMs(): number {
  const raw = process.env.LIVE_CACHE_TTL_MS;
  if (!raw) return DEFAULT_CACHE_TTL_MS;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_CACHE_TTL_MS;
}

export class RemoteM3uSource implements PlaylistSourceStrategy {
  public readonly kind = "remote-m3u";
  private readonly fetchFn: typeof fetch;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly nowFn: () => number;
  private readonly cache = new Map<string, CacheItem>();

  constructor(options: RemoteM3uSourceOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.ttlMs = options.ttlMs ?? resolveDefaultTtlMs();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    this.nowFn = options.nowFn ?? Date.now;
  }

  public supports(source: string): boolean {
    return HTTP_PROTOCOL_PATTERN.test(source.trim());
  }

  public clearCache(): void {
    this.cache.clear();
  }

  public async load(descriptor: PlaylistConfigEntry): Promise<string> {
    const url = descriptor.source.trim();
    const now = this.nowFn();
    const cached = this.cache.get(url);

    if (cached && cached.expiresAt > now) {
      return cached.text;
    }

    try {
      const response = await this.fetchFn(url, {
        headers: {
          "user-agent": BROWSER_UA,
          accept: "application/vnd.apple.mpegurl, application/x-mpegurl, text/plain, */*",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
        cache: "no-store",
      });

      if (!response.ok) {
        throw new LivePlaylistError(
          "LOAD_ERROR",
          `Failed to load remote playlist "${descriptor.name}" (HTTP ${response.status})`,
        );
      }

      const text = await response.text();
      if (this.ttlMs > 0) {
        this.cache.set(url, { text, expiresAt: now + this.ttlMs });
      }
      return text;
    } catch (error: unknown) {
      if (error instanceof LivePlaylistError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new LivePlaylistError(
        "LOAD_ERROR",
        `Failed to fetch remote playlist "${descriptor.name}": ${message}`,
        { cause: error },
      );
    }
  }
}
