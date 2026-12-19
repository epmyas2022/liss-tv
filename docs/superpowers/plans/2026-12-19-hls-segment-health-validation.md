# HLS Segment Health Validation & Hoster Priority Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reject HLS streams with hollow disguised PNG or 404 segments during server-side health checks, prioritize reliable video CDNs over `vimeos`/`tiktokcdn.com`, and fast-fail Altcha-gated `voe` embeds.

**Architecture:** `checkHlsManifestHealth` follows master-to-media playlists and probes 2 real sample segments (first + middle) in parallel using `Range: bytes=0-4095` and `normalizeDisguisedSegment` before declaring a stream `healthy`. Default hoster extractor priorities and `DEGRADED_STREAM_HOSTS` are updated so `Streamwish` runs first and `tiktokcdn.com`/`acek-cdn.com` are demoted behind reliable CDNs.

**Tech Stack:** Next.js / TypeScript / Node `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-19-hls-segment-health-validation-design.md`

## Global Constraints

- Strict TypeScript (no `any`), follow `AGENTS.md`.
- Never solve or bypass Altcha / CAPTCHA / proof-of-work challenges.
- Never add `tiktokcdn.com` to `DEAD_CDNS` (valid `tiktokcdn.com` streams remain usable as fallback).
- Run full test suite (`npm test`), `npx tsc --noEmit`, and `npx eslint` on all modified files before completion.

## Review Focus

1. **Servers that reject `Range` requests (`HTTP 416` or `400`):** Segment probe must retry once without the `Range` header before treating the segment as dead.
2. **AES-128 encrypted HLS playlists (`#EXT-X-KEY:METHOD=AES-128`):** Encrypted segments do NOT start with MPEG-TS sync byte `0x47` even when valid; if the media playlist declares `#EXT-X-KEY`, skip MPEG-TS sync validation and only check `status 200/206` + `byteLength >= 188` and non-hollow image.
3. **Single-segment or 2-segment playlists:** Sample index calculation (`0` and `Math.floor(len / 2)`) must deduplicate indices so a 1-segment playlist is probed once, not twice.
4. **Master playlist with relative variant and segment URIs:** Relative URIs (`720p/index.m3u8`, `seg0.ts`) must resolve cleanly via `new URL(uri, baseUrl).href` without throwing on query strings.
5. **Large segment without `Range` support:** If a server ignores `Range` and streams a 10MB `.ts` file, read only the first `4096` bytes via `res.body.getReader()` and `cancel()` the stream so health checks stay fast (< 2.5s) and low-memory.

---

### Task 1: Reorder Hoster Priorities, Add `tiktokcdn.com` to Degraded Hosts, and Fast-Fail Altcha in Voe

**Files:**
- Modify: `strategies/_shared/extractors/streamwish.extractor.ts:190-194`
- Modify: `strategies/_shared/extractors/voe.extractor.ts:110-150`
- Modify: `strategies/_shared/extractors/vidhide.extractor.ts:57-61`
- Modify: `strategies/_shared/extractors/vimeos.extractor.ts:61-65`
- Modify: `strategies/_shared/extractors/index.ts:31-37`
- Modify: `strategies/_shared/embed69/vidurl.resolver.ts:113-118`
- Test: `tests/strategies/_shared/hoster-extractors.test.ts`
- Test: `tests/strategies/_shared/vidurl.resolver.test.ts`

**Interfaces:**
- Produces:
  - `StreamwishExtractor.priority = 0`, `VoeExtractor.priority = 1`, `VidhideExtractor.priority = 2`, `VimeosExtractor.priority = 3`
  - `DEFAULT_HOSTER_EXTRACTORS` ordered `[StreamwishExtractor, VoeExtractor, VidhideExtractor, VimeosExtractor]`
  - `DEGRADED_STREAM_HOSTS = ["acek-cdn.com", "tiktokcdn.com"] as const`
  - `isVoeChallengeHtml(html: string): boolean` in `voe.extractor.ts`

- [ ] **Step 1: Write/update failing tests in `tests/strategies/_shared/hoster-extractors.test.ts` and `tests/strategies/_shared/vidurl.resolver.test.ts`**

Add tests asserting:
1. `getHosterPriority("streamwish") < getHosterPriority("voe") < getHosterPriority("vidhide") < getHosterPriority("vimeos")`.
2. `extractVoeM3u8` immediately returns `null` without following base64 fallbacks when HTML contains `<altcha-widget` / `Confirm you&#039;re human`.
3. `isDegradedStreamHost("https://p19-ad-site-sign-sg.tiktokcdn.com/ad-site/seg.image")` is `true`, and `resolveVidurlStreams` places `tiktokcdn.com` behind a healthy non-degraded CDN (`hanerix.com`).

- [ ] **Step 2: Run tests to verify RED**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/hoster-extractors.test.ts tests/strategies/_shared/vidurl.resolver.test.ts`
Expected: FAIL on priority ordering and `isDegradedStreamHost("...tiktokcdn.com...")`.

- [ ] **Step 3: Implement priority updates, Altcha fast-fail, and `tiktokcdn.com` degraded host**

Update the 6 source files listed above.

- [ ] **Step 4: Run tests to verify GREEN**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/hoster-extractors.test.ts tests/strategies/_shared/vidurl.resolver.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/extractors/streamwish.extractor.ts strategies/_shared/extractors/voe.extractor.ts strategies/_shared/extractors/vidhide.extractor.ts strategies/_shared/extractors/vimeos.extractor.ts strategies/_shared/extractors/index.ts strategies/_shared/embed69/vidurl.resolver.ts tests/strategies/_shared/hoster-extractors.test.ts tests/strategies/_shared/vidurl.resolver.test.ts
git commit -m "feat(extractors): prioritize streamwish over vimeos, demote tiktokcdn, and fast-fail voe altcha"
```

---

### Task 2: Real Sample Segment Health Verification in `checkHlsManifestHealth`

**Files:**
- Modify: `strategies/_shared/extractors/health.ts`
- Test: `tests/strategies/_shared/vidurl.resolver.test.ts`

**Interfaces:**
- Consumes: `normalizeDisguisedSegment` from `@/utils/m3u8-segment`.
- Produces in `strategies/_shared/extractors/health.ts`:
  - `StreamHealthCheckOptions` extended with `verifySegments?: boolean` (default `true`) and `segmentTimeoutMs?: number` (default `2_500`).
  - `export function pickSampleSegmentUris(mediaPlaylistBody: string, mediaPlaylistUrl: string): string[]` (extracts unique `[first, middle]` absolute segment URLs; Review Focus #3 & #4).
  - `checkHlsManifestHealth` follows master playlist (`#EXT-X-STREAM-INF`) to highest-bandwidth media playlist, detects `#EXT-X-KEY` (Review Focus #2), probes sampled segments in parallel reading at most `4096` bytes via `reader` + `cancel()` (Review Focus #5) with `Range: bytes=0-4095` and single retry without `Range` on HTTP 416/400 (Review Focus #1). Rejects hollow disguised PNG (`< 188B` or `normalizeDisguisedSegment(bytes) === null`) and `404`/`410` as `status: "dead"`.

- [ ] **Step 1: Write failing tests in `tests/strategies/_shared/vidurl.resolver.test.ts`**

Add tests covering:
1. `pickSampleSegmentUris` picks `[first, middle]` for multi-segment playlists and deduplicates 1-segment playlists.
2. `checkHlsManifestHealth` returns `status: "dead"` (`reason: "hollow-disguised-segment"`) when a master playlist points to a media playlist whose middle segment is a 70-byte hollow PNG (`tiktokcdn.com` failure mode).
3. `checkHlsManifestHealth` returns `status: "dead"` (`reason: "segment-http-404"`) when a sampled segment returns HTTP 404.
4. `checkHlsManifestHealth` returns `status: "healthy"` when sampled segments are valid disguised PNG+MPEG-TS (`70B PNG + 3*188B TS`) or AES-128 encrypted segments (`#EXT-X-KEY` with `>= 188B` binary payload) or when server returns `416` on `Range` and succeeds on fallback without `Range`.

- [ ] **Step 2: Run tests to verify RED**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/vidurl.resolver.test.ts`
Expected: FAIL (`pickSampleSegmentUris` not exported / hollow segment returns `"healthy"`).

- [ ] **Step 3: Implement segment sampling health check in `strategies/_shared/extractors/health.ts`**

Implement `resolveHighestBandwidthVariantUrl`, `pickSampleSegmentUris`, `readLeadingBytes(res, maxBytes)`, and `probeSampleSegment` inside `strategies/_shared/extractors/health.ts`. Ensure existing tests that mock only the manifest URL (e.g., returning a minimal `#EXTM3U\n#EXT-X-STREAM-INF...\nindex.m3u8` where `okFetch` always returns the same manifest response) continue to pass cleanly.

- [ ] **Step 4: Run full test suite, type-check, and lint**

Run: `npm test`
Run: `npx tsc --noEmit`
Run: `npx eslint strategies/_shared/extractors/health.ts strategies/_shared/extractors/index.ts strategies/_shared/extractors/streamwish.extractor.ts strategies/_shared/extractors/voe.extractor.ts strategies/_shared/extractors/vidhide.extractor.ts strategies/_shared/extractors/vimeos.extractor.ts strategies/_shared/embed69/vidurl.resolver.ts tests/strategies/_shared/hoster-extractors.test.ts tests/strategies/_shared/vidurl.resolver.test.ts`
Expected: PASS, 0 errors.

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/extractors/health.ts tests/strategies/_shared/vidurl.resolver.test.ts
git commit -m "feat(extractors): verify real sample segments in HLS health check to reject hollow PNG and 404 streams"
```
