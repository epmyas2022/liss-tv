export const STARTUP_CUSHION_MIN_SECONDS = 12;
export const STARTUP_CUSHION_MAX_WAIT_MS = 7_000;
export const REBUFFER_CUSHION_MIN_SECONDS = 8;
export const REBUFFER_CUSHION_MAX_WAIT_MS = 6_000;
export const REBUFFER_SUSTAINED_THRESHOLD_MS = 1_500;
export const REBUFFER_COOLDOWN_MS = 8_000;
export const REBUFFER_LOW_WATERMARK_SECONDS = 1.5;

const RANGE_START_TOLERANCE_SECONDS = 0.5;
const EOF_CUSHION_MARGIN_SECONDS = 0.5;
const SATISFIED_EPSILON_SECONDS = 0.05;
const INITIAL_SEEK_SETTLE_TOLERANCE_SECONDS = 3;

export interface BufferedTimeRangesLike {
  readonly length: number;
  start(index: number): number;
  end(index: number): number;
}

export function computeBufferedAheadSeconds(
  ranges: BufferedTimeRangesLike | null | undefined,
  anchorTimeSeconds: number,
): number {
  if (!ranges || ranges.length <= 0 || !Number.isFinite(anchorTimeSeconds)) {
    return 0;
  }

  const anchor = Math.max(0, anchorTimeSeconds);
  let bestAhead = 0;

  for (let i = 0; i < ranges.length; i++) {
    let start: number;
    let end: number;
    try {
      start = ranges.start(i);
      end = ranges.end(i);
    } catch {
      continue;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    if (
      start - RANGE_START_TOLERANCE_SECONDS <= anchor &&
      end >= anchor
    ) {
      const ahead = Math.max(0, end - anchor);
      if (ahead > bestAhead) {
        bestAhead = ahead;
      }
    }
  }

  return bestAhead;
}

export function isBufferCushionSatisfied(params: {
  bufferedAheadSeconds: number;
  currentTime: number;
  duration: number;
  targetSeconds: number;
}): boolean {
  const { bufferedAheadSeconds, currentTime, duration, targetSeconds } = params;
  if (!Number.isFinite(bufferedAheadSeconds) || bufferedAheadSeconds <= 0) {
    return false;
  }

  let effectiveTarget = targetSeconds;
  if (Number.isFinite(duration) && duration > 0) {
    const remaining = Math.max(
      0,
      duration - Math.max(0, currentTime) - EOF_CUSHION_MARGIN_SECONDS,
    );
    effectiveTarget = Math.min(targetSeconds, remaining);
  }

  return bufferedAheadSeconds >= effectiveTarget - SATISFIED_EPSILON_SECONDS;
}

export function resolveCushionAnchorTime(
  currentTime: number,
  startTime: number,
): number {
  const safeCurrent = Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0;
  if (
    Number.isFinite(startTime) &&
    startTime > 0 &&
    safeCurrent < Math.max(0, startTime - INITIAL_SEEK_SETTLE_TOLERANCE_SECONDS)
  ) {
    return startTime;
  }
  return safeCurrent;
}

export interface BufferCushionTickInput {
  isBuffering: boolean;
  userPaused: boolean;
  isCushioning: boolean;
  bufferedAheadSeconds: number;
  nowMs: number;
}

export interface BufferCushionController {
  evaluateTick: (input: BufferCushionTickInput) => boolean;
  markRebufferCompleted: (nowMs: number) => void;
  reset: () => void;
}

export function createBufferCushionController(options?: {
  sustainedBufferingThresholdMs?: number;
  rebufferCooldownMs?: number;
  lowWatermarkSeconds?: number;
}): BufferCushionController {
  const sustainedThresholdMs =
    options?.sustainedBufferingThresholdMs ?? REBUFFER_SUSTAINED_THRESHOLD_MS;
  const cooldownMs = options?.rebufferCooldownMs ?? REBUFFER_COOLDOWN_MS;
  const lowWatermarkSeconds =
    options?.lowWatermarkSeconds ?? REBUFFER_LOW_WATERMARK_SECONDS;

  let bufferingStartedAtMs: number | null = null;
  let lastRebufferCompletedAtMs: number | null = null;

  return {
    evaluateTick(input) {
      if (
        !input.isBuffering ||
        input.userPaused ||
        input.isCushioning ||
        input.bufferedAheadSeconds >= lowWatermarkSeconds
      ) {
        bufferingStartedAtMs = null;
        return false;
      }

      if (
        lastRebufferCompletedAtMs !== null &&
        input.nowMs - lastRebufferCompletedAtMs < cooldownMs
      ) {
        bufferingStartedAtMs = null;
        return false;
      }

      if (bufferingStartedAtMs === null) {
        bufferingStartedAtMs = input.nowMs;
        return false;
      }

      if (input.nowMs - bufferingStartedAtMs >= sustainedThresholdMs) {
        bufferingStartedAtMs = null;
        return true;
      }

      return false;
    },
    markRebufferCompleted(nowMs) {
      bufferingStartedAtMs = null;
      lastRebufferCompletedAtMs = nowMs;
    },
    reset() {
      bufferingStartedAtMs = null;
      lastRebufferCompletedAtMs = null;
    },
  };
}
