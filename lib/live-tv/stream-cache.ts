import type { LiveStreamHeaders } from "@/lib/live-tv/types";

const DEFAULT_MAX_BYTES = 96 * 1024 * 1024;
const DEFAULT_MANIFEST_TTL_MS = 2_000;
const DEFAULT_SEGMENT_TTL_MS = 12_000;

export interface CachedStreamEntry {
  body: Uint8Array;
  contentType: string;
  status: number;
  effectiveUrl: string;
  streamHeaders?: LiveStreamHeaders;
  contentRange?: string;
  acceptRanges?: string;
  expiresAt: number;
}

export interface LiveStreamCacheOptions {
  maxBytes?: number;
  manifestTtlMs?: number;
  segmentTtlMs?: number;
  nowFn?: () => number;
}

export class LiveStreamCache {
  private readonly maxBytes: number;
  private readonly manifestTtlMs: number;
  private readonly segmentTtlMs: number;
  private readonly nowFn: () => number;
  private readonly entries = new Map<string, CachedStreamEntry>();
  private readonly inFlight = new Map<string, Promise<CachedStreamEntry | null>>();
  private totalBytes = 0;

  constructor(options: LiveStreamCacheOptions = {}) {
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.manifestTtlMs = options.manifestTtlMs ?? DEFAULT_MANIFEST_TTL_MS;
    this.segmentTtlMs = options.segmentTtlMs ?? DEFAULT_SEGMENT_TTL_MS;
    this.nowFn = options.nowFn ?? Date.now;
  }

  public getOrFetch(
    key: string,
    kind: "manifest" | "segment",
    fetcher: () => Promise<Omit<CachedStreamEntry, "expiresAt"> | null>,
  ): Promise<CachedStreamEntry | null> {
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.expiresAt > this.nowFn()) {
        // Promote to most-recently-used position
        this.entries.delete(key);
        this.entries.set(key, existing);
        return Promise.resolve(existing);
      }
      this.deleteEntry(key, existing);
    }

    const pending = this.inFlight.get(key);
    if (pending) {
      return pending;
    }

    let settled = false;
    let promise: Promise<CachedStreamEntry | null> | null = null;
    promise = (async (): Promise<CachedStreamEntry | null> => {
      try {
        const result = await fetcher();
        if (!result) {
          return null;
        }
        const ttlMs = kind === "manifest" ? this.manifestTtlMs : this.segmentTtlMs;
        const entry: CachedStreamEntry = {
          ...result,
          expiresAt: this.nowFn() + ttlMs,
        };
        if (
          this.inFlight.get(key) === promise &&
          entry.body.byteLength <= this.maxBytes
        ) {
          this.setEntry(key, entry);
        }
        return entry;
      } finally {
        settled = true;
        if (this.inFlight.get(key) === promise) {
          this.inFlight.delete(key);
        }
      }
    })();

    if (!settled) {
      this.inFlight.set(key, promise);
    }

    return promise;
  }

  public invalidate(key: string): void {
    const existing = this.entries.get(key);
    if (existing) {
      this.deleteEntry(key, existing);
    }
    this.inFlight.delete(key);
  }

  public clear(): void {
    this.entries.clear();
    this.inFlight.clear();
    this.totalBytes = 0;
  }

  public getStats(): { entries: number; bytes: number; inFlight: number } {
    return {
      entries: this.entries.size,
      bytes: this.totalBytes,
      inFlight: this.inFlight.size,
    };
  }

  private setEntry(key: string, entry: CachedStreamEntry): void {
    const existing = this.entries.get(key);
    if (existing) {
      this.deleteEntry(key, existing);
    }

    while (
      this.entries.size > 0 &&
      this.totalBytes + entry.body.byteLength > this.maxBytes
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestEntry = this.entries.get(oldestKey);
      if (oldestEntry) {
        this.deleteEntry(oldestKey, oldestEntry);
      }
    }

    this.entries.set(key, entry);
    this.totalBytes += entry.body.byteLength;
  }

  private deleteEntry(key: string, entry: CachedStreamEntry): void {
    this.entries.delete(key);
    this.totalBytes -= entry.body.byteLength;
  }
}

export function buildStreamCacheKey(
  url: string,
  headers?: LiveStreamHeaders,
  rangeHeader?: string | null,
): string {
  const userAgent = headers?.userAgent ?? "";
  const referer = headers?.referer ?? "";
  const origin = headers?.origin ?? "";
  const range = rangeHeader ?? "";
  return `${url}|ua=${userAgent}|ref=${referer}|origin=${origin}|range=${range}`;
}

export const defaultLiveStreamCache = new LiveStreamCache();
