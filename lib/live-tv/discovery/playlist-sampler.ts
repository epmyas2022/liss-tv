import type { RawM3uEntry } from "@/lib/live-tv/types";

export const DEFAULT_BREAKER_MIN_SAMPLES = 10;

export interface PlaylistBucket {
  sourceKey: string;
  entries: RawM3uEntry[];
}

export interface TaggedPlaylistEntry {
  sourceKey: string;
  entry: RawM3uEntry;
}

export function interleavePlaylistEntries(
  buckets: PlaylistBucket[],
): TaggedPlaylistEntry[] {
  const result: TaggedPlaylistEntry[] = [];
  const seenUrls = new Set<string>();
  const cursors = new Array<number>(buckets.length).fill(0);

  let madeProgress = true;
  while (madeProgress) {
    madeProgress = false;
    for (let i = 0; i < buckets.length; i += 1) {
      const bucket = buckets[i];
      while (cursors[i] < bucket.entries.length) {
        const entry = bucket.entries[cursors[i]];
        cursors[i] += 1;
        if (seenUrls.has(entry.url)) continue;
        seenUrls.add(entry.url);
        result.push({ sourceKey: bucket.sourceKey, entry });
        madeProgress = true;
        break;
      }
    }
  }

  return result;
}

export interface CircuitBreakerOptions {
  minSamples?: number;
}

interface SourceStats {
  probed: number;
  alive: number;
  tripped: boolean;
}

export class PlaylistCircuitBreaker {
  private readonly minSamples: number;
  private readonly stats = new Map<string, SourceStats>();

  constructor(options: CircuitBreakerOptions = {}) {
    this.minSamples = Math.max(1, options.minSamples ?? DEFAULT_BREAKER_MIN_SAMPLES);
  }

  isTripped(sourceKey: string): boolean {
    return this.stats.get(sourceKey)?.tripped ?? false;
  }

  /**
   * Records a probe outcome for a playlist source.
   * Returns `true` only on the transition that trips the circuit breaker.
   */
  record(sourceKey: string, alive: boolean): boolean {
    let entry = this.stats.get(sourceKey);
    if (!entry) {
      entry = { probed: 0, alive: 0, tripped: false };
      this.stats.set(sourceKey, entry);
    }

    entry.probed += 1;
    if (alive) {
      entry.alive += 1;
    }

    if (!entry.tripped && entry.probed >= this.minSamples && entry.alive === 0) {
      entry.tripped = true;
      return true;
    }

    return false;
  }

  getTrippedSources(): string[] {
    const tripped: string[] = [];
    for (const [sourceKey, stat] of this.stats.entries()) {
      if (stat.tripped) tripped.push(sourceKey);
    }
    return tripped;
  }
}
