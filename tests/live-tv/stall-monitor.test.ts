import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PROLONGED_STALL_MS,
  DEFAULT_REBUFFER_THRESHOLD,
  DEFAULT_REBUFFER_WINDOW_MS,
  DEFAULT_SOURCE_COOLDOWN_MS,
  PlaybackStallTracker,
  pickNextHealthySourceIndex,
} from "@/components/live-tv/stall-monitor";

describe("PlaybackStallTracker", () => {
  it("exports expected default threshold constants", () => {
    assert.equal(DEFAULT_PROLONGED_STALL_MS, 10_000);
    assert.equal(DEFAULT_REBUFFER_WINDOW_MS, 30_000);
    assert.equal(DEFAULT_REBUFFER_THRESHOLD, 3);
    assert.equal(DEFAULT_SOURCE_COOLDOWN_MS, 60_000);
  });

  it("triggers failover on prolonged continuous buffering > 10s", () => {
    const tracker = new PlaybackStallTracker();

    const startResult = tracker.recordBufferingStart(0);
    assert.equal(startResult.shouldFailover, false);
    assert.equal(tracker.checkProlongedStall(9_999), false);
    assert.equal(tracker.checkProlongedStall(10_000), false);
    assert.equal(tracker.checkProlongedStall(10_001), true);

    tracker.recordPlaying(10_500);
    assert.equal(tracker.checkProlongedStall(25_000), false);
  });

  it("triggers failover on 3 rebuffering episodes within 30s window", () => {
    const tracker = new PlaybackStallTracker();

    const first = tracker.recordBufferingStart(0);
    assert.equal(first.shouldFailover, false);
    tracker.recordPlaying(2_000);

    const second = tracker.recordBufferingStart(8_000);
    assert.equal(second.shouldFailover, false);
    tracker.recordPlaying(10_000);

    const third = tracker.recordBufferingStart(18_000);
    assert.deepEqual(third, { shouldFailover: true, reason: "rebuffer_storm" });
  });

  it("does not trigger rebuffer storm if episodes are older than 30s", () => {
    const tracker = new PlaybackStallTracker();

    const first = tracker.recordBufferingStart(0);
    assert.equal(first.shouldFailover, false);
    tracker.recordPlaying(2_000);

    const second = tracker.recordBufferingStart(20_000);
    assert.equal(second.shouldFailover, false);
    tracker.recordPlaying(22_000);

    const third = tracker.recordBufferingStart(45_000);
    assert.equal(third.shouldFailover, false);
  });

  it("does not double-count duplicate buffering events before playing resumes", () => {
    const tracker = new PlaybackStallTracker();

    assert.equal(tracker.recordBufferingStart(0).shouldFailover, false);
    assert.equal(tracker.recordBufferingStart(1_000).shouldFailover, false);
    assert.equal(tracker.recordBufferingStart(2_000).shouldFailover, false);
    assert.equal(tracker.checkProlongedStall(10_001), true);
  });

  it("clears buffering state and episode history on reset", () => {
    const tracker = new PlaybackStallTracker();

    tracker.recordBufferingStart(0);
    tracker.recordPlaying(1_000);
    tracker.recordBufferingStart(5_000);
    tracker.reset();

    assert.equal(tracker.checkProlongedStall(20_000), false);
    assert.equal(tracker.recordBufferingStart(21_000).shouldFailover, false);
  });
});

describe("pickNextHealthySourceIndex", () => {
  it("skips cooled-down sources and returns null for single-source channels", () => {
    const singleSource = [{ id: "src-1" }];
    assert.equal(
      pickNextHealthySourceIndex(singleSource, 0, new Map(), 10_000),
      null,
    );

    const threeSources = [{ id: "src-1" }, { id: "src-2" }, { id: "src-3" }];
    const cooledDownUntil = new Map<string, number>([
      ["src-2", 10_000 + DEFAULT_SOURCE_COOLDOWN_MS],
    ]);

    // From src-1 (idx 0), src-2 is cooled down until 70_000 -> picks src-3 (idx 2)
    assert.equal(
      pickNextHealthySourceIndex(threeSources, 0, cooledDownUntil, 20_000),
      2,
    );

    // If both src-2 and src-3 are cooled down -> returns null (no thrashing)
    cooledDownUntil.set("src-3", 20_000 + DEFAULT_SOURCE_COOLDOWN_MS);
    assert.equal(
      pickNextHealthySourceIndex(threeSources, 0, cooledDownUntil, 30_000),
      null,
    );

    // After 60_000ms cooldown expires for src-2 (at t = 70_000), src-2 is selectable again
    assert.equal(
      pickNextHealthySourceIndex(threeSources, 0, cooledDownUntil, 70_000),
      1,
    );
  });
});
