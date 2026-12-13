# HLS Segment Integrity & Silent-Skip Fix

**Date:** 2026-12-12
**Size:** Small change

## Intent & Why

While watching series from Megadede (which routes all HLS segments through `/api/video/m3u8`), playback occasionally jumps forward ~10 seconds without stalling or showing a loading spinner. Rewinding 10 seconds skips the exact same spot again.

Root cause in the current pipeline:
1. In `app/api/video/m3u8/route.ts`, once upstream HTTP headers arrive (`200 OK`), the segment body is piped via `safeStream` without `Content-Length` and with `Cache-Control: public, max-age=86400, immutable`. If the upstream hoster drops the socket mid-transfer, `safeStream`'s `catch` block calls `ctrl.close()` instead of failing the response.
2. The browser receives a clean `200 OK` with truncated or empty bytes and caches it as `immutable`.
3. `hls.js` appends the truncated fragment (leaving a multi-second gap in MSE) and automatically jumps over the buffer hole without retrying or stalling. Rewinding hits the same MSE hole / cached broken segment.

## Goals, Non-Goals & Anti-Goals

- **Goal:** Prevent truncated or empty upstream HLS segments from ever being served as `200 OK` or cached as `immutable`, retrying automatically on the server when a mid-stream cut happens.
- **Goal:** Log a concise warning in the proxy whenever a truncated/corrupt segment is detected and retried, so genuine upstream file corruption can be distinguished from transient transfer cuts.
- **Non-goal:** Changing Megadede's extractor logic, hoster priority, or adding automatic source-switching on player buffer holes.
- **Anti-goal:** Degrading current playback smoothness/fluidity (keep concurrent ahead-of-time prefetching and buffer settings intact).

## Constraints

- Preserve existing `hls-concurrent-loader.ts` prefetch concurrency (`PREFETCH_AHEAD_COUNT = 3`) and player buffer configuration so smoothness is unaffected.
- Avoid `net::ERR_HTTP2_PROTOCOL_ERROR` caused by mismatched `Content-Length` on aborted chunked streams.
- Keep server memory bounded if an upstream ever returns an unexpectedly large payload (> 25 MB).
- Follow repository conventions (`AGENTS.md`: strict TypeScript, no `any` in new/modified code where avoidable, unit tests with mocked upstream responses).

## Approaches Considered

1. **Approach A — Full-segment buffering, integrity check & mid-stream retry in `/api/video/m3u8` (Picked):**
   Read each HLS segment completely in the proxy (up to a 25 MB cap), verify non-empty body and `Content-Length` match (when provided by upstream), and retry inside the existing retry loop if reading fails or truncates. Only return `200 OK` + `Cache-Control: immutable` for verified complete segments; return `502` + `Cache-Control: no-store` if all retries fail. Harden `hls-concurrent-loader.ts` to reject 0-byte responses and honor load timeouts.
   - *Trade-offs:* Uses ~1–4 MB of temporary server RAM per in-flight segment and adds minimal TTFB on the first segment, but has zero perceptible impact on playback fluidity (prefetch is 3 segments ahead), prevents HTTP/2 protocol errors, and eliminates silent truncations and poisoned caches at the source.
2. **Approach B — Keep chunked streaming in proxy, propagate `ctrl.error()` and validate on client:**
   Keep streaming chunk-by-chunk, call `ctrl.error()` on read failures, drop `immutable` on unsafe responses, and verify `X-Upstream-Length` in `hls-concurrent-loader.ts`.
   - *Trade-offs:* Zero server buffering memory, but slower client-side recovery and high risk of reintroducing HTTP/2 `PROTOCOL_ERROR` on mid-stream aborts.
3. **Approach C — Approach A + automatic fallback to `fallbackUrl` on large `hls.js` hole skips:**
   Adds player-side hole-jump detection to switch providers/servers automatically.
   - *Trade-offs:* Handles genuinely corrupt upstream source files, but adds complexity and risk of jarring source switches on minor glitches.

**Why Approach A was chosen:** It directly fixes both the silent skip and the poisoned-cache rewind bug with minimal surface area and no impact on playback fluidity.

## Design Details

### 1. Proxy Segment Integrity & Mid-Stream Retries (`app/api/video/m3u8/route.ts`)
- Extract a small, pure/testable helper for fetching and validating a segment body (e.g., `utils/m3u8-segment.ts` or helper imported by `route.ts`).
- Inside the existing retry loop (`RETRY_DELAYS_MS`):
  - Keep the 15s connect/header timeout; once headers arrive, switch to a body read timeout (25s) so stalled sockets mid-segment don't hang.
  - Parse upstream `Content-Length` (if valid positive integer).
  - If `Content-Length` is within `MAX_BUFFERED_SEGMENT_BYTES` (25 MB) or absent:
    - Read the full body into a `Uint8Array` (aborting if accumulated size exceeds `MAX_BUFFERED_SEGMENT_BYTES`, falling back or treating as error).
    - Validate: `body.byteLength > 0`, and if upstream sent `Content-Length`, `body.byteLength === expectedLength`.
    - If reading throws or validation fails (empty or truncated), log a concise `console.warn` (`[m3u8 proxy] Incomplete segment ...`) and `continue` to the next retry attempt with a fresh connection (`connection: "close"`).
  - Return the complete `Uint8Array` with `200`/`206`, `Content-Length: String(body.byteLength)`, and `Cache-Control: public, max-age=86400, immutable`.
  - If all retries fail, return `502` with `Cache-Control: no-store`.
  - For non-transient errors (403/404), return upstream status with `Cache-Control: no-store`.
  - If upstream `Content-Length > MAX_BUFFERED_SEGMENT_BYTES`, stream directly without `immutable`, and call `ctrl.error(err)` on read errors instead of `ctrl.close()`.

### 2. Client Loader Guards (`utils/hls-concurrent-loader.ts`)
- Keep `PREFETCH_AHEAD_COUNT = 3` and concurrent prefetching unchanged.
- In `executeNormalFetch`:
  - Treat `data.byteLength === 0` (or mismatch with response `Content-Length` header if present) as a load error (`callbacks.onError`) so `hls.js` retries instead of appending an empty fragment.
  - Honor loader timeout from `config` (falling back to 20s) by aborting the fetch and calling `callbacks.onTimeout` if it stalls.
- In `prefetchSegment`:
  - Only cache when `data.byteLength > 0` and matches `Content-Length` (if present); otherwise discard so `load()` does a fresh fetch.

## Left to the Builder

- Exact helper file placement and function signatures for clean unit testing.
- Unit tests covering:
  1. Mid-stream read error / truncated body triggers retry and succeeds on next attempt.
  2. Empty body or persistent truncation returns `502` with `Cache-Control: no-store` (never `200` + `immutable`).
  3. Complete segment returns `200` with `Cache-Control: public, max-age=86400, immutable` and accurate `Content-Length`.
  4. `hls-concurrent-loader.ts` rejects 0-byte / truncated responses instead of caching or calling `onSuccess`.
