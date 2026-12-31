import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeBufferedAheadSeconds,
  createBufferCushionController,
  isBufferCushionSatisfied,
  resolveCushionAnchorTime,
  type BufferedTimeRangesLike,
} from "@/utils/buffer-cushion-policy";

function makeRanges(pairs: Array<[number, number]>): BufferedTimeRangesLike {
  return {
    length: pairs.length,
    start: (i: number) => pairs[i][0],
    end: (i: number) => pairs[i][1],
  };
}

test("computeBufferedAheadSeconds measures contiguous buffer ahead of anchor time", () => {
  const ranges = makeRanges([
    [0, 18],
    [120, 136],
  ]);

  assert.equal(computeBufferedAheadSeconds(ranges, 5), 13);
  assert.ok(Math.abs(computeBufferedAheadSeconds(ranges, 119.7) - 16.3) < 0.001);
  assert.equal(computeBufferedAheadSeconds(ranges, 50), 0);
  assert.equal(computeBufferedAheadSeconds(makeRanges([]), 0), 0);
  assert.equal(computeBufferedAheadSeconds(null, 10), 0);
});

test("isBufferCushionSatisfied clamps target near end of stream", () => {
  assert.equal(
    isBufferCushionSatisfied({
      bufferedAheadSeconds: 11.5,
      currentTime: 100,
      duration: 5400,
      targetSeconds: 12,
    }),
    false,
  );
  assert.equal(
    isBufferCushionSatisfied({
      bufferedAheadSeconds: 12.1,
      currentTime: 100,
      duration: 5400,
      targetSeconds: 12,
    }),
    true,
  );

  // Only 5s left in the video -> 4.6s buffered satisfies 12s target
  assert.equal(
    isBufferCushionSatisfied({
      bufferedAheadSeconds: 4.6,
      currentTime: 595,
      duration: 600,
      targetSeconds: 12,
    }),
    true,
  );
});

test("resolveCushionAnchorTime uses startTime until initial seek settles", () => {
  assert.equal(resolveCushionAnchorTime(0, 600), 600);
  assert.equal(resolveCushionAnchorTime(2, 600), 600);
  assert.equal(resolveCushionAnchorTime(598, 600), 598);
  assert.equal(resolveCushionAnchorTime(610, 600), 610);
  assert.equal(resolveCushionAnchorTime(12, 0), 12);
});

test("createBufferCushionController triggers rebuffer hysteresis only after sustained stall and respects cooldown", () => {
  const policy = createBufferCushionController({
    sustainedBufferingThresholdMs: 1500,
    rebufferCooldownMs: 8000,
  });

  // First waiting tick starts timer without triggering
  assert.equal(
    policy.evaluateTick({
      isBuffering: true,
      userPaused: false,
      isCushioning: false,
      bufferedAheadSeconds: 0.2,
      nowMs: 10_000,
    }),
    false,
  );

  // Still under 1500ms
  assert.equal(
    policy.evaluateTick({
      isBuffering: true,
      userPaused: false,
      isCushioning: false,
      bufferedAheadSeconds: 0.4,
      nowMs: 11_000,
    }),
    false,
  );

  // Reaches 1500ms sustained stall -> triggers rebuffer cushion
  assert.equal(
    policy.evaluateTick({
      isBuffering: true,
      userPaused: false,
      isCushioning: false,
      bufferedAheadSeconds: 0.4,
      nowMs: 11_500,
    }),
    true,
  );

  policy.markRebufferCompleted(15_000);

  // Within 8s cooldown -> does NOT re-trigger even after 2s waiting
  assert.equal(
    policy.evaluateTick({
      isBuffering: true,
      userPaused: false,
      isCushioning: false,
      bufferedAheadSeconds: 0,
      nowMs: 18_000,
    }),
    false,
  );
  assert.equal(
    policy.evaluateTick({
      isBuffering: true,
      userPaused: false,
      isCushioning: false,
      bufferedAheadSeconds: 0,
      nowMs: 20_000,
    }),
    false,
  );

  // After cooldown (23_500 > 15_000 + 8_000), sustained stall triggers again
  assert.equal(
    policy.evaluateTick({
      isBuffering: true,
      userPaused: false,
      isCushioning: false,
      bufferedAheadSeconds: 0.1,
      nowMs: 23_500,
    }),
    false,
  );
  assert.equal(
    policy.evaluateTick({
      isBuffering: true,
      userPaused: false,
      isCushioning: false,
      bufferedAheadSeconds: 0.1,
      nowMs: 25_000,
    }),
    true,
  );

  // User paused or sufficient buffer resets timer
  assert.equal(
    policy.evaluateTick({
      isBuffering: true,
      userPaused: false,
      isCushioning: false,
      bufferedAheadSeconds: 0.2,
      nowMs: 35_000,
    }),
    false,
  );
  assert.equal(
    policy.evaluateTick({
      isBuffering: true,
      userPaused: true,
      isCushioning: false,
      bufferedAheadSeconds: 0.2,
      nowMs: 36_000,
    }),
    false,
  );
  assert.equal(
    policy.evaluateTick({
      isBuffering: true,
      userPaused: false,
      isCushioning: false,
      bufferedAheadSeconds: 0.2,
      nowMs: 36_500,
    }),
    false,
  );
});
