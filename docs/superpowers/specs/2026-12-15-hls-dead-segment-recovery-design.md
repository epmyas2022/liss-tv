# HLS Dead Segment Recovery (Web + Smart TV)

**Date:** 2026-12-15
**Status:** Approved

## Intent & Why

When an upstream HLS CDN (such as Megadede's `acek-cdn.com` `_n` single-variant streams) drops or hangs permanently on a single segment (e.g. `seg-5-v1-a1.ts` never responds), both the Web player (`liss-tv`) and the Android TV app (`lisstv_smarttv`) currently freeze for 30–100 seconds retrying and then terminate with a fatal playback error.

The goal is to preserve segment integrity for recoverable transient failures while ensuring a genuinely dead segment never freezes or kills playback.

## Goals

- Always attempt to recover the missing segment first: fast bounded retries, then fallback to other quality variants in the same master playlist if available (in both Web and Smart TV).
- If the segment is unrecoverable across all variants (or only one variant exists), cleanly skip **only that single segment** and resume playback at the next segment without fatal error.
- Keep wait time bounded (~8–15s max instead of 32–100s) before recovering or skipping.
- Stop skipping and surface a normal playback error if **3 consecutive segments** fail (indicating a dead host or expired token rather than an isolated bad segment).

## Non-Goals & Anti-Goals

- Do **not** revert to serving empty/truncated `200 OK` responses (which caused false skips on transient network hiccups).
- Do **not** auto-switch Megadede embed servers on the first bad segment (too slow and fails when only one server is alive).

## Approaches Considered

1. **Bounded retry → per-segment variant fallback → controlled single-segment skip (with 3-consecutive-failure circuit breaker) [Selected]:** Recovers transient hiccups and multi-variant gaps without losing video, and gracefully skips isolated dead segments on single-variant CDNs without crashing.
2. **Immediate server switch on first dead segment:** Avoids losing 4–6s if another host works, but adds a 3–6s re-extraction pause and still fails when only one server is available.
3. **Aggressive short timeout + immediate skip:** Minimizes stalls, but reintroduces unnecessary skips on minor network blips.

## Design Summary

### 1. Web (`liss-tv`)
- **`utils/m3u8-segment.ts`**: Tighten retry budget (`SEGMENT_CONNECT_TIMEOUT_MS = 5_000`, `SEGMENT_BODY_TIMEOUT_MS = 6_000`, `SEGMENT_RETRY_DELAYS_MS = [300, 700]`) so dead segments fail cleanly in ~10–15s instead of 40–80s.
- **`utils/hls-concurrent-loader.ts`**:
  - Track available level playlists in `levelFragmentsMap` and, when loading fragment `sn` fails on the active level, attempt equivalent fragment `sn` from other loaded levels (higher quality first, excluding failed level) before reporting error.
  - In `configureHlsInstance`, attach an `hlsError` listener for `fragLoadError` / `fragLoadTimeOut`: after `hls.js` exhausts retries on a fragment, if consecutive skipped fragments `< 3`, advance `media.currentTime` to `frag.start + frag.duration + 0.15` and call `instance.startLoad(nextStart)` to resume cleanly; reset the consecutive counter on any successful `hlsFragLoaded`.
- **`components/player/MobileAndDesk/index.tsx` & `components/player/SmartTv/index.tsx`**: Align `fragLoadingMaxRetry: 2` and `fragLoadingTimeOut: 12000` so `hls.js` hands off to recovery promptly.

### 2. Smart TV (`lisstv_smarttv`)
- **`lib/features/player/data/local_hls_prefetch_proxy.dart`**:
  - Tighten primary on-miss retry budget (`maxFetchAttempts: 2`, `connectionTimeout: 5s`, `responseHeaderTimeout: 6s`, `chunkStallTimeout: 5s`) so lower-variant fallback triggers quickly.
  - Add an optional `onUnrecoverableSegment(int variantIdx, int segmentIdx, double startSec, double durationSec)` callback invoked only after primary + all lower variants fail for a requested segment.
- **Player controller (`lisstv_smarttv`)**:
  - Listen to `onUnrecoverableSegment`: if consecutive unrecoverable segments `< 3`, seek to `startSec + durationSec + 0.15` (resuming playback cleanly instead of surfacing a fatal error); reset the consecutive counter once playback advances normally. If `>= 3` consecutive segments fail, allow the normal error / server fallback flow.

## Left to the Builder

- Exact placement of the `onUnrecoverableSegment` wiring in `lisstv_smarttv`'s player controller (verify existing error/seek handlers before editing).
- Unit tests in both repositories covering: variant fallback on segment failure, single-segment skip, consecutive-skip reset on success, and 3-consecutive-failure circuit breaker.
