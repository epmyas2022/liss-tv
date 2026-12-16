# HLS Dead Segment Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recover dead/hanging HLS segments first via fast bounded retries and cross-variant fallback, and cleanly skip a single genuinely unrecoverable segment (with a 3-consecutive-failure circuit breaker) in both Web (`liss-tv`) and Android TV (`lisstv_smarttv`).

**Architecture:** Both platforms share the same 3-tier recovery pipeline: (1) tight per-attempt timeouts/retries so transient blips still recover without 40–100s stalls, (2) per-segment fallback to alternate quality variants in the same master playlist, and (3) a controlled single-segment seek skip when all variants fail, bounded by a 3-consecutive-failure circuit breaker that lets genuine host/token failures surface normally.

**Tech Stack:** Next.js / TypeScript / `hls.js` / Node `node:test` (`liss-tv`); Flutter / Dart / `video_player` (`lisstv_smarttv`).

**Spec:** `docs/superpowers/specs/2026-12-15-hls-dead-segment-recovery-design.md`

## Global Constraints

- Never serve empty or truncated `200 OK` segment responses (preserve full segment integrity checks).
- Strict TypeScript (no `any` in new/modified helper signatures); follow `AGENTS.md`.
- Maximum consecutive skipped segments before allowing normal fatal error: `3` (`MAX_CONSECUTIVE_SEGMENT_SKIPS = 3`).
- Skip target offset: `segmentStart + segmentDuration + 0.15` seconds, clamped below total media duration when near EOF.
- Run unit tests + type-check/analyze in both repositories before completion.

## Review Focus

1. **Dead final segment (near EOF):** Skipping `frag.start + frag.duration + 0.15` on the last segment must not seek past `media.duration` or trigger an infinite seek loop; if `nextStart >= duration - 0.25`, do not skip.
2. **Duplicate error events for the same segment `sn`:** `hls.js` or ExoPlayer may fire multiple retries/errors for the same segment before the seek settles; deduplicate by `(level, sn)` / `segmentIdx` so one dead segment only counts once toward the 3-skip breaker.
3. **Variant segment count mismatch:** Alternate quality variants may have fewer segments than the active level; guard index lookups (`sn` lookup by `frag.sn` or `segIdx < altSegments.length`) so out-of-bounds never throws.
4. **Consecutive skip counter reset:** Any subsequent healthy segment load (`hlsFragLoaded` in Web; healthy on-miss/cache serve of a higher `segIdx` in Smart TV) resets consecutive skips back to `0`.
5. **Disposed player / unmounted widget during async skip:** In Smart TV, `onUnrecoverableSegment` fires from the local HTTP server async handler; `player_screen.dart` must check `mounted && !_exiting && _videoController != null && _videoController!.value.isInitialized` before calling `seekTo`.

---

### Task 1: Tighten Web Segment Proxy Retry Budget (`liss-tv`)

**Files:**
- Modify: `utils/m3u8-segment.ts:1-6`
- Test: `tests/utils/m3u8-segment.test.ts`

**Interfaces:**
- Produces: exported constants `SEGMENT_CONNECT_TIMEOUT_MS = 5_000`, `SEGMENT_BODY_TIMEOUT_MS = 6_000`, `SEGMENT_RETRY_DELAYS_MS = [300, 700] as const`.

- [ ] **Step 1: Write the failing test**

Add a test in `tests/utils/m3u8-segment.test.ts` asserting the tightened bounded defaults:
```ts
test("uses bounded connect/body timeouts and 2 retry delays so dead segments fail promptly", () => {
  assert.equal(SEGMENT_CONNECT_TIMEOUT_MS, 5_000);
  assert.equal(SEGMENT_BODY_TIMEOUT_MS, 6_000);
  assert.deepEqual(SEGMENT_RETRY_DELAYS_MS, [300, 700]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/utils/m3u8-segment.test.ts`
Expected: FAIL on `8000 !== 5000`.

- [ ] **Step 3: Update timeout and retry constants in `utils/m3u8-segment.ts`**

Set:
- `export const SEGMENT_CONNECT_TIMEOUT_MS = 5_000;`
- `export const SEGMENT_BODY_TIMEOUT_MS = 6_000;`
- `export const SEGMENT_RETRY_DELAYS_MS = [300, 700] as const;`

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/utils/m3u8-segment.test.ts`
Expected: PASS (all tests in file pass).

- [ ] **Step 5: Commit**

```bash
git add utils/m3u8-segment.ts tests/utils/m3u8-segment.test.ts
git commit -m "perf(hls): tighten segment proxy timeout and retry budget"
```

---

### Task 2: Web Per-Segment Variant Fallback & Controlled Single-Segment Skip (`liss-tv`)

**Files:**
- Modify: `utils/hls-concurrent-loader.ts`
- Modify: `components/player/MobileAndDesk/index.tsx:188-192`
- Modify: `components/player/SmartTv/index.tsx:374-378`
- Test: `tests/utils/hls-concurrent-loader.test.ts`

**Interfaces:**
- Produces in `utils/hls-concurrent-loader.ts`:
  - `export const MAX_CONSECUTIVE_SEGMENT_SKIPS = 3;`
  - `export const SEGMENT_SKIP_OFFSET_SEC = 0.15;`
  - `export function findAlternateVariantFragmentUrl(level: number, sn: number): string | null` (searches `levelFragmentsMap` for other levels containing `sn`, preferring higher level index first).
  - `export function createDeadSegmentRecoveryController(options?: { maxConsecutiveSkips?: number; skipOffsetSec?: number })` with `{ handleFragError(instance, data): boolean; recordFragLoaded(sn): void; getConsecutiveSkips(): number }`.
  - Wired into `ConcurrentFragmentLoader.load` (on primary failure, tries alternate variant URLs from `findAlternateVariantFragmentUrl` before calling `callbacks.onError`) and `configureHlsInstance` (listens to `hlsError` for `fragLoadError`/`fragLoadTimeOut` and `hlsFragLoaded` to reset).

- [ ] **Step 1: Write the failing tests in `tests/utils/hls-concurrent-loader.test.ts`**

Add tests covering:
1. `ConcurrentFragmentLoader` falls back to an alternate level's fragment URL for the same `sn` when the primary fragment returns HTTP 502, and delivers `onSuccess` without skipping.
2. `createDeadSegmentRecoveryController` advances `media.currentTime` to `frag.start + frag.duration + 0.15` and calls `instance.startLoad(nextStart)` when a fatal/exhausted `fragLoadError` or `fragLoadTimeOut` occurs.
3. Duplicate errors for the same `sn` only count once and do not double-seek (Review Focus #2).
4. `recordFragLoaded` resets `consecutiveSkips` to `0` (Review Focus #4).
5. After `3` consecutive distinct dead segments, the 4th returns `false` (circuit breaker stops skipping).
6. Near-EOF dead segment (`frag.start + frag.duration + 0.15 >= media.duration - 0.25`) returns `false` without seeking past EOF (Review Focus #1).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/utils/hls-concurrent-loader.test.ts`
Expected: FAIL with missing exports (`MAX_CONSECUTIVE_SEGMENT_SKIPS`, `createDeadSegmentRecoveryController`).

- [ ] **Step 3: Implement variant fallback and dead-segment recovery in `utils/hls-concurrent-loader.ts` and align `hls.config`**

- In `utils/hls-concurrent-loader.ts`:
  - Add `MAX_CONSECUTIVE_SEGMENT_SKIPS = 3`, `SEGMENT_SKIP_OFFSET_SEC = 0.15`, `EOF_SKIP_GUARD_SEC = 0.25`.
  - Add `registerLevelFragments(levelIndex: number, fragments: HlsFragmentLike[])` (used by `hlsLevelLoaded` and tests) and `findAlternateVariantFragmentUrls(failedLevel: number, sn: number): string[]` (ordered descending by level index, excluding `failedLevel`, guarding missing `sn` — Review Focus #3).
  - In `ConcurrentFragmentLoader.load`, when the primary URL fails (HTTP error or network/incomplete failure) and `context.frag` has numeric `level` and `sn`, try each alternate variant URL once with the remaining timeout before invoking `callbacks.onError`.
  - Implement `createDeadSegmentRecoveryController` and attach it in `configureHlsInstance` on `hlsError` (`fragLoadError` / `fragLoadTimeOut` when `data.fatal` or retry exhausted) and `hlsFragLoaded`.
- In `components/player/MobileAndDesk/index.tsx` and `components/player/SmartTv/index.tsx`:
  - Update `fragLoadingMaxRetry: 2` and `fragLoadingTimeOut: 12000`.

- [ ] **Step 4: Run tests, type-check, and lint**

Run: `node --import ./tests/register.mjs --test tests/utils/hls-concurrent-loader.test.ts`
Run: `npx tsc --noEmit`
Run: `npx eslint utils/hls-concurrent-loader.ts tests/utils/hls-concurrent-loader.test.ts`
Expected: PASS, 0 errors.

- [ ] **Step 5: Commit**

```bash
git add utils/hls-concurrent-loader.ts components/player/MobileAndDesk/index.tsx components/player/SmartTv/index.tsx tests/utils/hls-concurrent-loader.test.ts
git commit -m "feat(hls): add web per-segment variant fallback and controlled dead-segment skip"
```

---

### Task 3: Smart TV Bounded Primary Retries & Controlled Dead-Segment Skip (`lisstv_smarttv`)

**Files:**
- Modify: `C:\Users\casti\Desktop\apps\lisstv_smarttv\lib\features\player\data\local_hls_prefetch_proxy.dart`
- Modify: `C:\Users\casti\Desktop\apps\lisstv_smarttv\lib\features\player\presentation\screens\player_screen.dart:293-340`
- Test: `C:\Users\casti\Desktop\apps\lisstv_smarttv\test\features\player\data\local_hls_prefetch_proxy_test.dart`

**Interfaces:**
- Produces in `LocalHlsPrefetchProxy`:
  - Updated defaults: `maxFetchAttempts = 2`, `connectionTimeout = Duration(seconds: 5)`, `responseHeaderTimeout = Duration(seconds: 6)`, `chunkStallTimeout = Duration(seconds: 5)`.
  - New optional constructor callback: `final void Function(int variantIdx, int segmentIdx, double startSec, double durationSec)? onUnrecoverableSegment;`
  - Helper `double segmentStartSeconds(int variantIdx, int segmentIdx)` and `double segmentDurationSeconds(int variantIdx, int segmentIdx)` computed from `_variantSegmentDurations`.
- Consumed in `player_screen.dart`:
  - Passes `onUnrecoverableSegment` to `LocalHlsPrefetchProxy` with a `3`-consecutive-skip guard (`_consecutiveDeadSegmentSkips`, `_lastSkippedSegmentKey`) and EOF guard (`nextPos < duration - 250ms`), seeking via `controller.seekTo(nextPos)` when `mounted && !_exiting && controller.value.isInitialized`, and resetting `_consecutiveDeadSegmentSkips = 0` in `_onVideoTick` once playback advances cleanly.

- [ ] **Step 1: Write the failing test in `test/features/player/data/local_hls_prefetch_proxy_test.dart`**

Add tests verifying:
1. Default `LocalHlsPrefetchProxy()` uses `maxFetchAttempts == 2`, `connectionTimeout == Duration(seconds: 5)`, `responseHeaderTimeout == Duration(seconds: 6)`, `chunkStallTimeout == Duration(seconds: 5)`.
2. When a segment fails in primary AND no alternate variant has it (single-variant playlist), `onUnrecoverableSegment` is invoked with `(variantIdx: 0, segmentIdx: 1, startSec: 4.0, durationSec: 4.0)`.
3. When a lower variant DOES succeed, `onUnrecoverableSegment` is NOT invoked.

- [ ] **Step 2: Run test to verify it fails**

Run (in `C:\Users\casti\Desktop\apps\lisstv_smarttv`):
`flutter test test/features/player/data/local_hls_prefetch_proxy_test.dart`
Expected: FAIL (`onUnrecoverableSegment` parameter not defined / timeout assertion mismatch).

- [ ] **Step 3: Implement `onUnrecoverableSegment` in `local_hls_prefetch_proxy.dart` and wire it in `player_screen.dart`**

- In `local_hls_prefetch_proxy.dart`:
  - Update default constructor values (`maxFetchAttempts = 2`, `connectionTimeout = Duration(seconds: 5)`, `responseHeaderTimeout = Duration(seconds: 6)`, `chunkStallTimeout = Duration(seconds: 5)`).
  - Add `this.onUnrecoverableSegment` optional callback field.
  - Add `segmentStartSeconds(variantIdx, segIdx)` and `segmentDurationSeconds(variantIdx, segIdx)`.
  - In `_streamSegmentOnMiss`, right before returning `502 Bad Gateway` (after both `_tryStreamSingleUri` and `_fetchFromLowerVariants` fail, and `!_disposed`), invoke `onUnrecoverableSegment?.call(variantIdx, segIdx, startSec, durSec)`.
- In `player_screen.dart`:
  - Track `_consecutiveDeadSegmentSkips` and `_lastSkippedSegmentIdx` (reset on new stream load and when `_onVideoTick` sees playback advance > 1.5s past last skip).
  - Pass `onUnrecoverableSegment` to `LocalHlsPrefetchProxy`: deduplicate same `segmentIdx`, enforce `< 3` consecutive skips, guard `mounted && !_exiting && _videoController != null && _videoController!.value.isInitialized`, guard EOF (`nextMs < durationMs - 250`), and call `_videoController!.seekTo(Duration(milliseconds: nextMs))` + `_videoController!.play()`.

- [ ] **Step 4: Run tests and analyzer**

Run (in `C:\Users\casti\Desktop\apps\lisstv_smarttv`):
`flutter test test/features/player/data/local_hls_prefetch_proxy_test.dart`
`flutter analyze lib/features/player/data/local_hls_prefetch_proxy.dart lib/features/player/presentation/screens/player_screen.dart`
Expected: PASS, 0 issues.

- [ ] **Step 5: Commit**

```bash
git add lib/features/player/data/local_hls_prefetch_proxy.dart lib/features/player/presentation/screens/player_screen.dart test/features/player/data/local_hls_prefetch_proxy_test.dart
git commit -m "feat(player): add bounded retries and controlled dead-segment skip"
```
