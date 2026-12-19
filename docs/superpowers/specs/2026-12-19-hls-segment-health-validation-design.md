# HLS Segment Health Validation & Hoster Priority Hardening

**Date:** 2026-12-19
**Status:** Approved

## Intent & Why

Across all providers that share `strategies/_shared/extractors` (`Megadede`, `Pelismart`, `SoloLatino`, `Gnula`, `PoseidonHD`), playback frequently skips or aborts to alternatives because `VimeosExtractor` has the highest priority (`0`) and commonly serves `tiktokcdn.com` playlists whose disguised `.image` segments have been purged or stripped by TikTok Ads CDN into hollow 70-byte 1×1 PNGs or HTTP 404s. Because `checkHlsManifestHealth` currently validates only that the `.m3u8` text contains `#EXTM3U` without inspecting actual media segments, broken streams pass health checks and reach the player.

Additionally, `voe.sx` now gates embeds behind an Altcha proof-of-work challenge (which must not be bypassed), so failing fast avoids wasting resolution budget.

## Goals

- Sample real media segments (start + middle of the playlist) inside `checkHlsManifestHealth` before accepting a stream as `healthy`, rejecting hollow disguised image segments (`< 188B` or missing MPEG-TS sync) and dead `404`/`410` segments.
- Reorder default hoster extractor priorities so real video CDNs are attempted before disguised-image CDNs: `Streamwish (0)` → `Voe (1)` → `Vidhide (2)` → `Vimeos (3)`.
- Include `tiktokcdn.com` alongside `acek-cdn.com` in `DEGRADED_STREAM_HOSTS` in `vidurl.resolver.ts`.
- Fast-fail in `VoeExtractor` when an Altcha / human-verification gate is detected.

## Non-Goals & Anti-Goals

- Do **not** solve or bypass Altcha / CAPTCHA / proof-of-work challenges.
- Do **not** add `tiktokcdn.com` to `DEAD_CDNS` (healthy `tiktokcdn.com` playlists should still work as a fallback when their sampled segments contain valid MPEG-TS video).

## Approaches Considered

1. **Real segment health sampling + hoster reprioritization + Altcha fast-fail [Selected]:** Prevents hollow/dead streams from ever reaching the player while keeping intact `tiktokcdn.com` streams usable as fallback.
2. **Block `tiktokcdn.com` completely in `DEAD_CDNS`:** Simpler, but discards working episodes hosted exclusively on `tiktokcdn.com`.
3. **Skip segment sampling and only reorder priorities:** Still allows broken `tiktokcdn.com` or `acek-cdn.com` streams to reach the player whenever they are the only extracted candidate.

## Design Summary

- **`strategies/_shared/extractors/health.ts`**:
  - Add `verifySegments?: boolean` (default `true`) and `segmentTimeoutMs?: number` (default `2_500`) to `StreamHealthCheckOptions`.
  - When a manifest is `#EXTM3U`, resolve the highest-bandwidth variant if it is a master playlist (`#EXT-X-STREAM-INF`), extract segment URIs, pick up to 2 sample segments (`index 0` and `Math.floor(len / 2)`), and fetch them in parallel with `Range: bytes=0-4095`.
  - Reject as `dead` if any sampled segment returns `404`/`410` or fails `normalizeDisguisedSegment(bytes)` (hollow image / no MPEG-TS sync) or has 0 bytes.
  - Keep `checkHlsManifestHealth` backward-compatible for playlists that have no segment URIs yet or when a server rejects `Range` (`416` → retry without `Range`) or when `verifySegments: false`.
  - Note: in `verifyHlsManifestHealth` / `checkHlsManifestHealth`, if a test passes a mock `fetchFn` that only stubs the manifest URL (returning a 1-line `#EXTM3U` with a relative `index.m3u8` or no media segments), handle sub-manifest / segment probes cleanly without breaking legitimate mocks (e.g., if the playlist has `#EXT-X-STREAM-INF` and the sub-manifest returns non-200 dead, mark dead; if segment probe times out transiently, mark `transient_failure`).
- **`strategies/_shared/extractors/{streamwish,voe,vidhide,vimeos}.extractor.ts` & `index.ts`**:
  - Set priorities: `StreamwishExtractor = 0`, `VoeExtractor = 1`, `VidhideExtractor = 2`, `VimeosExtractor = 3`, and order `DEFAULT_HOSTER_EXTRACTORS` accordingly.
  - In `VoeExtractor`, detect `<altcha-widget` / `Confirm you're human` / `Confirm you&#039;re human` and immediately return `null`.
- **`strategies/_shared/embed69/vidurl.resolver.ts`**:
  - Update `DEGRADED_STREAM_HOSTS = ["acek-cdn.com", "tiktokcdn.com"] as const`.
