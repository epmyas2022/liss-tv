export const DEFAULT_PROLONGED_STALL_MS = 10_000;
export const DEFAULT_REBUFFER_WINDOW_MS = 30_000;
export const DEFAULT_REBUFFER_THRESHOLD = 3;
export const DEFAULT_SOURCE_COOLDOWN_MS = 60_000;

export interface StallTrackerOptions {
  prolongedStallMs?: number;
  rebufferWindowMs?: number;
  rebufferThreshold?: number;
}

export interface BufferingStartResult {
  shouldFailover: boolean;
  reason?: "rebuffer_storm";
}

export class PlaybackStallTracker {
  private readonly prolongedStallMs: number;
  private readonly rebufferWindowMs: number;
  private readonly rebufferThreshold: number;
  private bufferingStartedAtMs: number | null = null;
  private recentRebufferTimestamps: number[] = [];

  constructor(options: StallTrackerOptions = {}) {
    this.prolongedStallMs =
      options.prolongedStallMs ?? DEFAULT_PROLONGED_STALL_MS;
    this.rebufferWindowMs =
      options.rebufferWindowMs ?? DEFAULT_REBUFFER_WINDOW_MS;
    this.rebufferThreshold =
      options.rebufferThreshold ?? DEFAULT_REBUFFER_THRESHOLD;
  }

  recordBufferingStart(nowMs: number): BufferingStartResult {
    if (this.bufferingStartedAtMs !== null) {
      return { shouldFailover: false };
    }

    this.bufferingStartedAtMs = nowMs;
    this.pruneOldEpisodes(nowMs);
    this.recentRebufferTimestamps.push(nowMs);

    if (this.recentRebufferTimestamps.length >= this.rebufferThreshold) {
      return { shouldFailover: true, reason: "rebuffer_storm" };
    }

    return { shouldFailover: false };
  }

  recordPlaying(nowMs: number): void {
    this.bufferingStartedAtMs = null;
    this.pruneOldEpisodes(nowMs);
  }

  checkProlongedStall(nowMs: number): boolean {
    if (this.bufferingStartedAtMs === null) {
      return false;
    }

    return nowMs - this.bufferingStartedAtMs > this.prolongedStallMs;
  }

  reset(): void {
    this.bufferingStartedAtMs = null;
    this.recentRebufferTimestamps = [];
  }

  private pruneOldEpisodes(nowMs: number): void {
    const windowStartMs = nowMs - this.rebufferWindowMs;
    this.recentRebufferTimestamps = this.recentRebufferTimestamps.filter(
      (timestamp) => timestamp >= windowStartMs,
    );
  }
}

export function pickNextHealthySourceIndex(
  sources: ReadonlyArray<{ id: string }>,
  currentIndex: number,
  cooledDownUntil: ReadonlyMap<string, number>,
  nowMs: number,
): number | null {
  if (sources.length <= 1) {
    return null;
  }

  const safeCurrentIndex =
    currentIndex >= 0 && currentIndex < sources.length ? currentIndex : 0;

  for (let offset = 1; offset < sources.length; offset += 1) {
    const candidateIndex = (safeCurrentIndex + offset) % sources.length;
    const candidate = sources[candidateIndex];
    const cooldownExpiry = cooledDownUntil.get(candidate.id);
    if (cooldownExpiry === undefined || cooldownExpiry <= nowMs) {
      return candidateIndex;
    }
  }

  return null;
}
