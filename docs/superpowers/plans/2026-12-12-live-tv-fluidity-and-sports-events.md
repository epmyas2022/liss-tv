# Live TV Fluidity & On-Demand Sports Events Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Improve 24/7 live TV smoothness (real-throughput probing, fluidity-first ranking, shared proxy caching/coalescing, stall-based failover) and add on-demand live football event & backup stream extraction (starting with `lacancha.tv`) playing natively without iframes across Web, Mobile, and Android TV.

**Architecture:** Phase 1 hardens the existing M3U maintenance pipeline (`prober.ts`, `ranker.ts`), adds a bounded 96 MB LRU + in-flight coalescing cache (`stream-cache.ts`) inside `stream-handler.ts`, and adds a stall/rebuffering monitor to `LiveVideoPlayer`. Phase 2 introduces a SOLID Strategy layer under `lib/live-tv/sports/` (with a process-wide Playwright semaphore, `lacancha` provider, lazy cached resolution, and mid-match `401`/`403`/`410` transparent token re-resolution) merged fail-open into `LiveCatalogService` under a pinned `"Eventos en Vivo"` group plus automatic backups/resurrection for 24/7 sports channels.

**Tech Stack:** Next.js 16 App Router, TypeScript (`strict`), Node.js `node:test` + `node:assert/strict`, `hls.js`, `mpegts.js`, `cheerio`, `playwright` (production container, 8 GB RAM), `undici`.

**Spec:** `docs/superpowers/specs/2026-12-12-live-tv-fluidity-and-sports-events-design.md`

## Global Constraints

- Production runs on Dokploy with **8 GB RAM**, HTTP direct egress, and `playwright` active; `flaresolverr` and `warp` are obsolete and must NOT be used.
- Expected concurrency: 2–3 typical, 5–6 max simultaneous viewers; **zero iframes** (native HLS/MPEG-TS playback in `LiveVideoPlayer` and `/api/v1/live/*`).
- Follow `AGENTS.md`: Strategy pattern, SOLID, TypeScript `strict`, **no `any`**, **no `@ts-ignore`**, no new npm dependencies unless justified, all upstream URLs/headers stay server-side behind signed tokens.
- All unit tests use `node:test` (`npm test`) with mocked network/browser calls — never hit live upstream servers in tests.
- `npm run lint` and `npx tsc --noEmit` must pass cleanly at the end of each phase.

## Review Focus

1. **Unbounded segment body during throughput probing:** An upstream server ignores `Range` and sends `200 OK` with a multi-MB or infinite stream — `prober.ts` must stop reading at `1 MB` and cancel the reader cleanly without buffering unbounded memory. (Pinned in Task 1)
2. **Failed in-flight promise poisoning `stream-cache.ts`:** Two concurrent viewers request the same segment and the upstream fails — the rejected promise must be removed from `inFlight` immediately and never cached, so subsequent requests retry cleanly. (Pinned in Task 3)
3. **Single-source stall thrashing:** A channel with only 1 source buffers repeatedly — `LiveVideoPlayer` must not unmount/remount in a loop when no alternative non-cooled-down source exists. (Pinned in Task 4)
4. **Mid-match re-resolution infinite loop:** A dynamic sports stream returns `401`/`403`/`410`, triggers transparent re-resolution, and the freshly resolved URL *also* returns `403` — `stream-handler.ts` must retry at most once and return `502` instead of looping Playwright. (Pinned in Task 8)
5. **Sports provider failure blocking 24/7 catalog:** `SportsProviderRegistry` throws, hangs past timeout, or returns malformed event data — `LiveCatalogService.getPublicCatalog()` must fail-open and return all 24/7 channels intact. (Pinned in Task 9)

---

## File Structure

### Phase 1 — 24/7 Fluidity & Resilience
- Modify: `lib/live-tv/types.ts` — add optional `throughputKbps`, `segmentDownloadMs`, `startsAt`, `isDynamic` fields and `"too_slow_throughput"` status or reuse `"too_slow"`.
- Modify: `lib/live-tv/prober.ts` — download up to `512 KB`–`1 MB` sample of first segment to compute `throughputKbps` and `segmentDownloadMs`; reject below `minThroughputKbps`.
- Modify: `lib/live-tv/catalog/ranker.ts` — fluidity-first composite ranking (stable fast streams beat saturated 1080p), preserve host diversity.
- Modify: `scripts/maintain-m3u.ts` & `lib/live-tv/catalog/maintainer.ts` — expose `--min-throughput <kbps>`, wire default throughput threshold, bump default sports backup resilience, clean `config/live-catalog.default.json`.
- Create: `lib/live-tv/stream-cache.ts` — bounded 96 MB LRU cache + in-flight request coalescing for manifests (2 s TTL) and segments (12 s TTL).
- Modify: `lib/live-tv/stream-handler.ts` — integrate `stream-cache.ts` for manifests and segments (skip continuous MPEG-TS).
- Create: `components/live-tv/stall-monitor.ts` — pure, unit-testable stall/rebuffering detector (prolonged stall > 10 s or >= 3 stalls in 30 s) + per-source cooldown tracker (60 s).
- Modify: `components/live-tv/LiveHlsPlayer.tsx`, `components/live-tv/LiveMpegTsPlayer.tsx`, `components/live-tv/LiveVideoPlayer.tsx` — wire `stall-monitor.ts` and subtle failover HUD pill.

### Phase 2 — On-Demand Live Sports Events & Dynamic Backups (No Iframes)
- Create: `lib/live-tv/sports/types.ts` — domain models (`LiveSportsEvent`, `SportsSourceRef`, `ResolvedSportsStream`), `SportsEventProvider` interface, typed domain errors (`SportsProviderError`, `SportsStreamNotFoundError`, `SportsDrmUnsupportedError`).
- Create: `lib/live-tv/sports/registry.ts` — `SportsProviderRegistry` with per-provider timeout & fault isolation.
- Create: `lib/live-tv/sports/channel-matcher.ts` — matches sports signal names to canonical 24/7 `Deportes` channel IDs from `live-catalog.default.json`.
- Create: `lib/live-tv/sports/browser-pool.ts` — process-wide Playwright semaphore (max 2 concurrent live extractions, 15 s hard timeout, resource blocking, clean teardown).
- Create: `lib/live-tv/sports/providers/lacancha/{mapper.ts,get-events.ts,get-stream.ts,index.ts}` — `lacancha.tv` concrete Strategy (HTTP/Cheerio first, Playwright network interception fallback, DRM rejection).
- Create: `lib/live-tv/sports/service.ts` — `SportsLiveService` (5 min event cache, 20–30 min pre-match visibility window, lazy stream resolution with coalescing + expiry cache).
- Modify: `lib/live-tv/token.ts` & `lib/live-tv/manifest-rewriter.ts` — carry optional `dynamicSourceId` in `LiveTokenPayload` (supporting deferred entry tokens without raw upstream URL).
- Modify: `lib/live-tv/stream-handler.ts` & `services/v1-live.service.ts` — resolve `dynamicSourceId` lazily on demand, transparently re-resolve once on mid-match `401`/`403`/`410`, return deferred entry token for `/api/v1/live/stream`, pin `"Eventos en Vivo"` first in `categories`.
- Modify: `lib/live-tv/catalog.service.ts` & `components/live-tv/LiveTvWorkspace.tsx` — merge `"Eventos en Vivo"` + dynamic backups/resurrected `Deportes` channels fail-open; pin `"Eventos en Vivo"` first in UI, skip dynamic events on initial auto-play, format kickoff time in local timezone, and silently refresh catalog every 5 min.

---

## Phase 1 Tasks

### Task 1: Real-Throughput Segment Probing

**Files:**
- Modify: `lib/live-tv/types.ts:63-85`
- Modify: `lib/live-tv/prober.ts:260-460,550-625`
- Test: `tests/live-tv/prober.test.ts`

**Interfaces:**
- Produces in `lib/live-tv/types.ts`:
  - `ChannelProbeResult` extended with `throughputKbps?: number; segmentDownloadMs?: number;`
- Produces in `lib/live-tv/prober.ts`:
  - `ProbeOptions` extended with `minThroughputKbps?: number;`
  - `probeChannel(entry: RawM3uEntry, options?: ProbeOptions): Promise<ChannelProbeResult>`

- [ ] **Step 1: Write failing tests in `tests/live-tv/prober.test.ts`**

Add tests asserting:
1. `measures throughputKbps and segmentDownloadMs when downloading a real segment sample` — mock a 256 KB valid MPEG-TS segment (`0x47` sync bytes every 188 bytes) delivered over ~50 ms; assert `result.alive === true`, `typeof result.throughputKbps === "number"`, `result.throughputKbps > 0`, `typeof result.segmentDownloadMs === "number"`.
2. `rejects stream as too_slow when throughputKbps is below minThroughputKbps` — mock a 32 KB segment delayed by 200 ms (~1 280 kbps) with `minThroughputKbps: 5000`; assert `result.alive === false`, `result.status === "too_slow"`.
3. `caps segment read at 1 MB and cancels reader when upstream ignores Range header (Review Focus #1)` — mock a `200 OK` `ReadableStream` that yields 64 KB chunks indefinitely (tracking `cancelled = true`); assert `probeChannel` resolves with `alive: true`, stops reading at `<= 1024 * 1024` bytes, and invokes `cancel()`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/prober.test.ts`
Expected: FAIL on the 3 new tests (`throughputKbps` undefined / `minThroughputKbps` ignored).

- [ ] **Step 3: Extend `ChannelProbeResult` in `lib/live-tv/types.ts` and implement throughput measurement in `lib/live-tv/prober.ts`**

- In `lib/live-tv/types.ts`, add optional `throughputKbps?: number` and `segmentDownloadMs?: number` to `ChannelProbeResult`.
- In `lib/live-tv/prober.ts`:
  - Change segment range request to `bytes=0-524287` (`512 KB`) and cap `readSegmentSample` at `MAX_SEGMENT_SAMPLE_BYTES = 1024 * 1024` (`1 MB`), keeping early codec inspection on the first `16 KB` while continuing to read up to `512 KB` (or EOF) to measure sustained throughput (`(totalBytes * 8) / elapsedMs` kbps, with `elapsedMs = Math.max(1, Date.now() - segStart)`).
  - Always cancel the stream reader in `finally`.
  - When `options.minThroughputKbps` is set and `throughputKbps < options.minThroughputKbps` (only when `totalBytes >= 64 * 1024` so tiny mock fixtures in existing tests aren't falsely rejected), return `alive: false, status: "too_slow"`.
  - Propagate `throughputKbps` and `segmentDownloadMs` onto `ChannelProbeResult`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/live-tv/prober.test.ts`
Expected: PASS (all existing + 3 new tests).

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/types.ts lib/live-tv/prober.ts tests/live-tv/prober.test.ts
git commit -m "feat(live-tv): measure real segment throughput in channel prober"
```

---

### Task 2: Fluidity-First Ranking & Maintenance Pipeline Updates

**Files:**
- Modify: `lib/live-tv/catalog/ranker.ts:1-115`
- Modify: `lib/live-tv/catalog/maintainer.ts:41-58,510-525`
- Modify: `scripts/maintain-m3u.ts:9-46,86-189`
- Modify: `config/live-catalog.default.json` (verify/clean any dead curated URLs if present)
- Test: `tests/live-tv/catalog-ranker.test.ts`, `tests/live-tv/maintain-cli.test.ts`

**Interfaces:**
- Consumes: `ChannelProbeResult.throughputKbps` & `ProbeOptions.minThroughputKbps` from Task 1.
- Produces in `lib/live-tv/catalog/ranker.ts`:
  - `computeFluidityScore(candidate: ProbedCatalogCandidate): number`
  - `rankCandidates(candidates: ProbedCatalogCandidate[]): RankedWinner[]`
- Produces in `scripts/maintain-m3u.ts`:
  - `--min-throughput <kbps>` CLI flag (default `800`), `--no-min-throughput` flag.

- [ ] **Step 1: Write failing tests in `tests/live-tv/catalog-ranker.test.ts` and `tests/live-tv/maintain-cli.test.ts`**

- In `tests/live-tv/catalog-ranker.test.ts`:
  - `ranks a fast stable 720p HLS stream above a slow saturated 1080p stream` — candidate A: `720p`, HLS, `durationMs: 350`, `throughputKbps: 6500`; candidate B: `1080p`, HLS, `durationMs: 4800`, `throughputKbps: 900`; assert `rankCandidates([B, A])[0]` is candidate A.
  - `prefers 1080p over 720p when both streams are equally fast and stable` — candidate A: `720p`, `durationMs: 400`, `throughputKbps: 6000`; candidate B: `1080p`, `durationMs: 450`, `throughputKbps: 6500`; assert winner is B.
  - `preserves host diversity in selectTopCandidates when picking backups` — assert top 3 winners come from distinct hostnames when available.
- In `tests/live-tv/maintain-cli.test.ts`:
  - `parses --min-throughput and --no-min-throughput flags` — assert default `minThroughputKbps === 800`, `--min-throughput 1200` -> `1200`, `--no-min-throughput` -> `undefined`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog-ranker.test.ts tests/live-tv/maintain-cli.test.ts`
Expected: FAIL (720p loses to slow 1080p; `--min-throughput` unknown option).

- [ ] **Step 3: Implement fluidity-first scoring in `ranker.ts` and wire `minThroughputKbps` in `maintainer.ts` & `maintain-m3u.ts`**

- In `lib/live-tv/catalog/ranker.ts`, implement `computeFluidityScore(candidate)`:
  - Combine stability/speed points: fast latency bonus (penalize `durationMs > 2500` heavily), throughput bonus (capped around `5000+ kbps`, penalized if `< 1500 kbps`), HLS preference (+15 over MPEG-TS), affinity bonus, and quality tier bonus (small enough that a healthy 720p outscores a sluggish 1080p, but decisive when both are healthy).
  - Sort `rankCandidates` by `computeFluidityScore` descending, tie-breaking by `qualityTierRank`, `affinityScore`, and `durationMs`.
- In `lib/live-tv/catalog/maintainer.ts`, add `minThroughputKbps?: number` to `MaintainOptions` and pass it into `probeChannel`.
- In `scripts/maintain-m3u.ts`, add `DEFAULT_MIN_THROUGHPUT_KBPS = 800` and parse `--min-throughput` / `--no-min-throughput`.
- Review `config/live-catalog.default.json` and confirm no broken `mjh.nz` URLs remain (add a comment/note in `USAGE_TEXT` about running cron every 6–12 h with `GITHUB_TOKEN`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog-ranker.test.ts tests/live-tv/maintain-cli.test.ts tests/live-tv/catalog-maintainer.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/catalog/ranker.ts lib/live-tv/catalog/maintainer.ts scripts/maintain-m3u.ts tests/live-tv/catalog-ranker.test.ts tests/live-tv/maintain-cli.test.ts
git commit -m "feat(live-tv): prioritize fluidity over raw resolution in catalog ranking"
```

---

### Task 3: Bounded 96 MB LRU Stream Cache & Request Coalescing

**Files:**
- Create: `lib/live-tv/stream-cache.ts`
- Modify: `lib/live-tv/stream-handler.ts:179-495`
- Test: `tests/live-tv/stream-cache.test.ts`, `tests/live-tv/stream-route.test.ts`

**Interfaces:**
- Produces in `lib/live-tv/stream-cache.ts`:
  ```ts
  export interface CachedStreamEntry {
    body: Uint8Array;
    contentType: string;
    status: number;
    effectiveUrl: string;
    contentRange?: string;
    acceptRanges?: string;
    expiresAt: number;
  }

  export interface LiveStreamCacheOptions {
    maxBytes?: number; // default: 96 * 1024 * 1024 (96 MB)
    manifestTtlMs?: number; // default: 2_000
    segmentTtlMs?: number; // default: 12_000
    nowFn?: () => number;
  }

  export class LiveStreamCache {
    getOrFetch(
      key: string,
      kind: "manifest" | "segment",
      fetcher: () => Promise<Omit<CachedStreamEntry, "expiresAt"> | null>,
    ): Promise<CachedStreamEntry | null>;
    invalidate(key: string): void;
    clear(): void;
    getStats(): { entries: number; bytes: number; inFlight: number };
  }

  export function buildStreamCacheKey(
    url: string,
    headers?: LiveStreamHeaders,
    rangeHeader?: string | null,
  ): string;
  ```
- Consumes in `lib/live-tv/stream-handler.ts`: `LiveStreamCache` (optional injectable `streamCache` in `LiveStreamHandlerDeps`, defaulting to a module-level singleton with `96 MB` cap).

- [ ] **Step 1: Write failing tests in `tests/live-tv/stream-cache.test.ts` and `tests/live-tv/stream-route.test.ts`**

- In `tests/live-tv/stream-cache.test.ts`:
  1. `coalesces concurrent requests for the same key into a single upstream fetch` — fire 5 concurrent `getOrFetch` calls; assert `fetcher` called once and all 5 receive identical bytes.
  2. `serves cached manifest within 2s TTL and refetches after expiry` — advance `nowFn` past `2000 ms`; assert second fetch occurs.
  3. `evicts least-recently-used entries when maxBytes is exceeded` — configure `maxBytes: 100`, insert three 45-byte entries; assert oldest is evicted and `getStats().bytes <= 100`.
  4. `evicts in-flight entry immediately when fetcher rejects so next caller retries (Review Focus #2)` — first two concurrent calls reject; assert `getStats().inFlight === 0` and third call invokes `fetcher` again and succeeds.
  5. `does not cache null or oversized entries exceeding maxBytes`.
- In `tests/live-tv/stream-route.test.ts`:
  - `coalesces concurrent HLS segment requests from multiple viewers to 1 upstream fetch` — fire 3 concurrent `GET /api/live/stream?t=...&kind=segment` requests; assert `fetchFn` called only once.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import ./tests/register.mjs --test tests/live-tv/stream-cache.test.ts tests/live-tv/stream-route.test.ts`
Expected: FAIL (`lib/live-tv/stream-cache` does not exist).

- [ ] **Step 3: Implement `lib/live-tv/stream-cache.ts` and integrate into `lib/live-tv/stream-handler.ts`**

- Implement `LiveStreamCache` using JS `Map` insertion order for O(1) LRU promotion/eviction, tracking `totalBytes`, and cleaning up `inFlight.delete(key)` in `finally`.
- In `lib/live-tv/stream-handler.ts`:
  - Add `streamCache?: LiveStreamCache` to `LiveStreamHandlerDeps`.
  - Use `streamCache.getOrFetch(key, "manifest", ...)` for HLS manifests (skip caching when `probeOnly` or continuous `mpegts` stream).
  - Use `streamCache.getOrFetch(key, "segment", ...)` in `proxySegment` for buffered segments up to e.g. `16 MB` (only caching `200`/`206` responses, never `4xx`/`5xx`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/live-tv/stream-cache.test.ts tests/live-tv/stream-route.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/stream-cache.ts lib/live-tv/stream-handler.ts tests/live-tv/stream-cache.test.ts tests/live-tv/stream-route.test.ts
git commit -m "feat(live-tv): add 96MB LRU stream cache and request coalescing in proxy"
```

---

### Task 4: Stall-Based Auto-Failover in Live Players

**Files:**
- Create: `components/live-tv/stall-monitor.ts`
- Modify: `components/live-tv/LiveHlsPlayer.tsx:8-27,88-195`
- Modify: `components/live-tv/LiveMpegTsPlayer.tsx`
- Modify: `components/live-tv/LiveVideoPlayer.tsx:63-185,257-270`
- Test: `tests/live-tv/stall-monitor.test.ts`

**Interfaces:**
- Produces in `components/live-tv/stall-monitor.ts`:
  ```ts
  export const DEFAULT_PROLONGED_STALL_MS = 10_000;
  export const DEFAULT_REBUFFER_WINDOW_MS = 30_000;
  export const DEFAULT_REBUFFER_THRESHOLD = 3;
  export const DEFAULT_SOURCE_COOLDOWN_MS = 60_000;

  export interface StallTrackerOptions {
    prolongedStallMs?: number;
    rebufferWindowMs?: number;
    rebufferThreshold?: number;
  }

  export class PlaybackStallTracker {
    recordBufferingStart(nowMs: number): { shouldFailover: boolean; reason?: "rebuffer_storm" };
    recordPlaying(nowMs: number): void;
    checkProlongedStall(nowMs: number): boolean;
    reset(): void;
  }

  export function pickNextHealthySourceIndex(
    sources: ReadonlyArray<{ id: string }>,
    currentIndex: number,
    cooledDownUntil: ReadonlyMap<string, number>,
    nowMs: number,
  ): number | null;
  ```

- [ ] **Step 1: Write failing tests in `tests/live-tv/stall-monitor.test.ts`**

1. `triggers failover on prolonged continuous buffering > 10s` — `recordBufferingStart(0)`, `checkProlongedStall(9_999) === false`, `checkProlongedStall(10_001) === true`.
2. `triggers failover on 3 rebuffering episodes within 30s window` — 3 buffering/playing cycles at `t=0, 8s, 18s`; assert 3rd `recordBufferingStart` returns `{ shouldFailover: true, reason: "rebuffer_storm" }`.
3. `does not trigger rebuffer storm if episodes are older than 30s` — episodes at `t=0, 20s, 45s`; assert `shouldFailover === false`.
4. `pickNextHealthySourceIndex skips cooled-down sources and returns null for single-source channels (Review Focus #3)` — assert single-source channel returns `null`, and 3-source channel skips sources whose cooldown `> nowMs` and selects expired cooldowns after `60_000 ms`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/stall-monitor.test.ts`
Expected: FAIL (`components/live-tv/stall-monitor` does not exist).

- [ ] **Step 3: Implement `components/live-tv/stall-monitor.ts` and integrate into `LiveHlsPlayer`, `LiveMpegTsPlayer`, and `LiveVideoPlayer`**

- Implement `PlaybackStallTracker` and `pickNextHealthySourceIndex`.
- Add optional `onStallFailover?: () => void` prop to `LiveHlsPlayer` and `LiveMpegTsPlayer`:
  - Call `tracker.recordBufferingStart(Date.now())` on `waiting` (after initial playback or on prolonged initial load) and run a 1-second interval while buffering to check `tracker.checkProlongedStall(Date.now())`.
  - Call `tracker.recordPlaying(Date.now())` on `playing`.
  - When stall triggers, invoke `onStallFailover?.()`.
- In `LiveVideoPlayer.tsx`:
  - Replace `failedSourceIdsRef` `Set<string>` with a cooldown `Map<string, number>` (`cooledDownUntilRef`).
  - On `onStallFailover`, call `pickNextHealthySourceIndex`:
    - If a next healthy source exists: mark current source cooled down for `60_000 ms`, set a transient `failoverNotice` (e.g. `"Señal lenta, cambiando a Señal 2..."`), and switch via `onSelectSourceIndex(nextIdx)`.
    - If `null` (single-source channel or all sources cooled down): **do nothing** (do not unmount/loop the player).
  - Show `failoverNotice` in the buffering pill while tuning the new signal.

- [ ] **Step 4: Run tests, lint, and typecheck (Phase 1 verification gate)**

Run: `node --import ./tests/register.mjs --test tests/live-tv/*.test.ts`
Run: `npx tsc --noEmit`
Run: `npm run lint`
Expected: All PASS with zero errors.

- [ ] **Step 5: Commit**

```bash
git add components/live-tv/stall-monitor.ts components/live-tv/LiveHlsPlayer.tsx components/live-tv/LiveMpegTsPlayer.tsx components/live-tv/LiveVideoPlayer.tsx tests/live-tv/stall-monitor.test.ts
git commit -m "feat(live-tv): add stall-based auto-failover with source cooldown"
```

---

## Phase 2 Tasks

### Task 5: Sports Strategy Contracts, Registry & Channel Matcher

**Files:**
- Create: `lib/live-tv/sports/types.ts`
- Create: `lib/live-tv/sports/registry.ts`
- Create: `lib/live-tv/sports/channel-matcher.ts`
- Test: `tests/live-tv/sports-registry-and-matcher.test.ts`

**Interfaces:**
- Produces in `lib/live-tv/sports/types.ts`:
  ```ts
  export interface SportsSourceRef {
    id: string; // stable deterministic ID, e.g. "sports:lacancha:<hash>"
    providerId: string;
    label: string; // e.g. "ESPN", "Opción 1"
    targetUrl: string;
    channelHint?: string; // e.g. "ESPN 2", "DAZN LaLiga"
  }

  export interface LiveSportsEvent {
    id: string;
    providerId: string;
    title: string; // e.g. "Real Madrid vs Barcelona"
    league?: string;
    startsAt?: string; // ISO-8601 UTC
    isLive: boolean;
    logo?: string | null;
    sources: SportsSourceRef[];
  }

  export interface ResolvedSportsStream {
    streamUrl: string;
    headers: LiveStreamHeaders;
    format: LiveStreamFormat;
    expiresAt: number; // epoch ms
  }

  export interface SportsEventProvider {
    readonly id: string;
    readonly name: string;
    getEvents(signal?: AbortSignal): Promise<LiveSportsEvent[]>;
    resolveStream(
      source: SportsSourceRef,
      signal?: AbortSignal,
    ): Promise<ResolvedSportsStream>;
  }

  export class SportsProviderError extends Error { ... }
  export class SportsStreamNotFoundError extends SportsProviderError { ... }
  export class SportsDrmUnsupportedError extends SportsProviderError { ... }
  ```
- Produces in `lib/live-tv/sports/registry.ts`:
  - `SportsProviderRegistry` with `getAllEvents(options?: { timeoutMs?: number }): Promise<{ events: LiveSportsEvent[]; errors: string[] }>` and `resolveStream(source: SportsSourceRef, signal?: AbortSignal): Promise<ResolvedSportsStream>`.
- Produces in `lib/live-tv/sports/channel-matcher.ts`:
  - `matchSportsSourceToCatalogChannel(source: SportsSourceRef, catalog: LiveCatalogConfig): CatalogChannelDef | null` (matches only channels in `group === "Deportes"` using normalized aliases).

- [ ] **Step 1: Write failing tests in `tests/live-tv/sports-registry-and-matcher.test.ts`**

1. `SportsProviderRegistry isolates failing and timed-out providers and returns events from healthy providers`.
2. `SportsProviderRegistry routes resolveStream to the matching providerId and throws SportsProviderError for unknown providerId`.
3. `matchSportsSourceToCatalogChannel matches "ESPN 2 Latino", "DAZN LaLiga", "M+ LaLiga TV", and "TUDN" to their canonical Deportes catalog definitions and ignores non-Deportes channels`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/sports-registry-and-matcher.test.ts`
Expected: FAIL (modules do not exist).

- [ ] **Step 3: Implement `types.ts`, `registry.ts`, and `channel-matcher.ts`**

- Reuse normalization conventions from `lib/live-tv/catalog/matcher.ts` (diacritics stripping, token matching) restricted to `channel.group === "Deportes"`.
- In `SportsProviderRegistry.getAllEvents`, run providers in parallel with `AbortSignal.timeout(timeoutMs ?? 8_000)` and `Promise.allSettled` so one broken site never breaks others.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/live-tv/sports-registry-and-matcher.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/sports/types.ts lib/live-tv/sports/registry.ts lib/live-tv/sports/channel-matcher.ts tests/live-tv/sports-registry-and-matcher.test.ts
git commit -m "feat(live-tv): add sports event provider strategy contracts, registry, and channel matcher"
```

---

### Task 6: Process-Wide Playwright Pool & `lacancha` Provider

**Files:**
- Create: `lib/live-tv/sports/browser-pool.ts`
- Create: `lib/live-tv/sports/providers/lacancha/mapper.ts`
- Create: `lib/live-tv/sports/providers/lacancha/get-events.ts`
- Create: `lib/live-tv/sports/providers/lacancha/get-stream.ts`
- Create: `lib/live-tv/sports/providers/lacancha/index.ts`
- Test: `tests/live-tv/sports-browser-pool.test.ts`, `tests/live-tv/sports-lacancha.test.ts`

**Interfaces:**
- Consumes: `lib/live-tv/sports/types.ts` from Task 5.
- Produces in `lib/live-tv/sports/browser-pool.ts`:
  ```ts
  export interface BrowserPoolOptions {
    maxConcurrency?: number; // default: 2
    defaultTimeoutMs?: number; // default: 15_000
  }

  export class PlaywrightSemaphore {
    run<T>(task: (signal: AbortSignal) => Promise<T>, timeoutMs?: number): Promise<T>;
    getActiveCount(): number;
  }

  export const sharedPlaywrightSemaphore: PlaywrightSemaphore; // process-wide singleton via globalThis Symbol.for
  export function extractMediaUrlWithPlaywright(
    targetUrl: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<{ streamUrl: string; headers: LiveStreamHeaders; format: LiveStreamFormat }>;
  ```
- Produces in `lib/live-tv/sports/providers/lacancha/index.ts`:
  - `createLacanchaProvider(deps?: LacanchaProviderDeps): SportsEventProvider`

- [ ] **Step 1: Write failing tests in `tests/live-tv/sports-browser-pool.test.ts` and `tests/live-tv/sports-lacancha.test.ts`**

- In `tests/live-tv/sports-browser-pool.test.ts`:
  1. `PlaywrightSemaphore enforces maxConcurrency = 2 and releases slot on error or timeout`.
  2. `PlaywrightSemaphore aborts task that exceeds timeoutMs`.
- In `tests/live-tv/sports-lacancha.test.ts`:
  1. `mapper extracts events, kickoff ISO timestamps, and multiple source options from mocked lacancha HTML`.
  2. `getStream resolves direct .m3u8 + Referer/Origin via HTTP without launching Playwright when embed HTML exposes the stream URL`.
  3. `getStream falls back to injected browserExtractor when HTTP HTML does not expose a direct .m3u8`.
  4. `getStream throws SportsDrmUnsupportedError when manifest contains Widevine/PlayReady/ClearKey DRM or .mpd encrypted stream`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import ./tests/register.mjs --test tests/live-tv/sports-browser-pool.test.ts tests/live-tv/sports-lacancha.test.ts`
Expected: FAIL (modules do not exist).

- [ ] **Step 3: Implement `browser-pool.ts` and `providers/lacancha/*`**

- In `browser-pool.ts`:
  - Store `sharedPlaywrightSemaphore` on `globalThis` (`Symbol.for("liss-tv.playwright-semaphore")`) with `maxConcurrency = 2` so live sports and VOD scrapers share a bounded budget.
  - In `extractMediaUrlWithPlaywright`, launch headless Chromium via `playwright`, block `image`/`font`/`stylesheet`/`media` ad/tracker requests, listen to `page.on("response")` for `.m3u8` / `mpegurl` URLs (ignoring `.mpd` DRM manifests), capture `referer`, `origin`, `user-agent`, and close context/browser in `finally` within `15_000 ms`.
- In `providers/lacancha/`:
  - Base URL configurable via `LACANCHA_BASE_URL` env var (default `"https://lacancha.tv"`).
  - `get-events.ts`: fetch schedule via HTTP/Cheerio, map via `mapper.ts`.
  - `get-stream.ts`: try direct HTTP/Cheerio extraction first (following nested player URLs); if no `.m3u8` found, delegate to `browserExtractor` (`extractMediaUrlWithPlaywright`); validate manifest is not DRM (`#EXT-X-KEY` with `KEYFORMAT` matching `widevine`/`playready`/`com.apple.streamingkeydelivery` or `.mpd`), else throw `SportsDrmUnsupportedError`; default `expiresAt = Date.now() + 8 * 60_000`.
  - *(Note for implementer: before finalizing selectors in `mapper.ts`, run a quick manual reachability check against `lacancha.tv` to confirm current DOM structure and direct egress compatibility from the Dokploy environment.)*

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/live-tv/sports-browser-pool.test.ts tests/live-tv/sports-lacancha.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/sports/browser-pool.ts lib/live-tv/sports/providers/lacancha tests/live-tv/sports-browser-pool.test.ts tests/live-tv/sports-lacancha.test.ts
git commit -m "feat(live-tv): add shared Playwright semaphore and lacancha sports provider"
```

---

### Task 7: `SportsLiveService` (Pre-Match Window, Lazy Resolution & Coalescing)

**Files:**
- Create: `lib/live-tv/sports/service.ts`
- Test: `tests/live-tv/sports-service.test.ts`

**Interfaces:**
- Consumes: `SportsProviderRegistry` (Task 5), `createLacanchaProvider` (Task 6).
- Produces in `lib/live-tv/sports/service.ts`:
  ```ts
  export const SPORTS_EVENTS_GROUP = "Eventos en Vivo";
  export const DEFAULT_PRE_MATCH_WINDOW_MS = 25 * 60 * 1000; // 25 min before kickoff
  export const DEFAULT_POST_MATCH_WINDOW_MS = 3 * 60 * 60 * 1000; // 3 h after kickoff

  export class SportsLiveService {
    getActiveEvents(): Promise<{ events: LiveSportsEvent[]; errors: string[] }>;
    getSourceRefById(sourceId: string): Promise<SportsSourceRef | null>;
    resolveSourceById(sourceId: string, options?: { forceRefresh?: boolean }): Promise<ResolvedSportsStream | null>;
    invalidateResolvedStream(sourceId: string): void;
  }

  export const sportsLiveService: SportsLiveService;
  ```

- [ ] **Step 1: Write failing tests in `tests/live-tv/sports-service.test.ts`**

1. `filters events to only live matches and matches starting within 25 minutes` — mock 4 events: (a) live now, (b) starts in 15 min, (c) starts in 2 hours, (d) started 5 hours ago; assert only (a) and (b) are returned.
2. `caches getActiveEvents for 5 minutes and serves cached results without hitting registry again`.
3. `coalesces concurrent resolveSourceById calls into 1 provider resolution and caches until expiresAt`.
4. `invalidateResolvedStream + forceRefresh forces a fresh provider resolution`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/sports-service.test.ts`
Expected: FAIL (`lib/live-tv/sports/service` does not exist).

- [ ] **Step 3: Implement `lib/live-tv/sports/service.ts`**

- Keep an indexed `Map<sourceId, SportsSourceRef>` populated whenever `getActiveEvents()` refreshes.
- Maintain `resolvedCache: Map<sourceId, ResolvedSportsStream>` and `inFlightResolutions: Map<sourceId, Promise<ResolvedSportsStream | null>>` (cleaning `inFlightResolutions` in `finally`).
- Feature-flaggable via `LIVE_SPORTS_ENABLED` env var (default enabled unless `"false"`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/live-tv/sports-service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/sports/service.ts tests/live-tv/sports-service.test.ts
git commit -m "feat(live-tv): add SportsLiveService with pre-match window and coalesced lazy resolution"
```

---

### Task 8: Deferred Dynamic Tokens & Mid-Match Transparent Re-Resolution

**Files:**
- Modify: `lib/live-tv/token.ts:15-124`
- Modify: `lib/live-tv/manifest-rewriter.ts:6-27`
- Modify: `lib/live-tv/stream-handler.ts:31-37,179-571`
- Modify: `services/v1-live.service.ts:70-76,170-238`
- Test: `tests/live-tv/token-and-rewriter.test.ts`, `tests/live-tv/stream-route.test.ts`, `tests/live-tv/v1-live-routes.test.ts`

**Interfaces:**
- Consumes: `SportsLiveService.resolveSourceById` & `invalidateResolvedStream` from Task 7.
- Produces in `lib/live-tv/token.ts`:
  - `LiveTokenPayload`: `{ url?: string; headers?: LiveStreamHeaders; dynamicSourceId?: string; exp: number }` (valid if `url` is `http(s)://...` OR `dynamicSourceId` is a non-empty string).
- Produces in `lib/live-tv/manifest-rewriter.ts`:
  - `RewriteLiveManifestOptions` extended with `dynamicSourceId?: string;` (propagated into every rewritten variant/segment token).
- Produces in `lib/live-tv/stream-handler.ts`:
  - `LiveStreamHandlerDeps` extended with `resolveDynamicSource?: (sourceId: string, options?: { forceRefresh?: boolean }) => Promise<ResolvedSportsStream | null>;`

- [ ] **Step 1: Write failing tests**

- In `tests/live-tv/token-and-rewriter.test.ts`:
  - `seals and opens deferred token with dynamicSourceId and no raw url`
  - `rewriteLiveManifest propagates dynamicSourceId into rewritten manifest and segment tokens`
- In `tests/live-tv/stream-route.test.ts`:
  - `resolves deferred dynamicSourceId token lazily on entry request`
  - `transparently re-resolves dynamicSourceId once when upstream returns 403 mid-match`
  - `stops after 1 re-resolution retry when refreshed upstream also returns 403 (Review Focus #4)` — assert `resolveDynamicSource` is called once with `forceRefresh: true` and handler returns `502` without looping.
- In `tests/live-tv/v1-live-routes.test.ts`:
  - `POST /api/v1/live/stream returns deferred dynamicSourceId entry token without blocking on upstream probe for dynamic channels`

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import ./tests/register.mjs --test tests/live-tv/token-and-rewriter.test.ts tests/live-tv/stream-route.test.ts tests/live-tv/v1-live-routes.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement deferred tokens, re-resolution retry, and v1 deferred response**

- In `lib/live-tv/token.ts`: allow `dynamicSourceId?: string` on `LiveTokenPayload`; accept payload when `typeof record.url === "string" && /^https?:\/\//i.test(record.url)` OR `typeof record.dynamicSourceId === "string" && record.dynamicSourceId.length > 0`.
- In `lib/live-tv/manifest-rewriter.ts`: thread `options.dynamicSourceId` into `sealLiveToken`.
- In `lib/live-tv/stream-handler.ts`:
  - When `kind=entry` has `payload.dynamicSourceId` (or `?channelId=` starts with `"sports:"`), resolve lazily via `resolveDynamicSource(id)`.
  - On `401`/`403`/`410` from upstream in `proxyChannelOrManifest` or `proxySegment` when `dynamicSourceId` is present and `retried === false`: invalidate cache, call `resolveDynamicSource(dynamicSourceId, { forceRefresh: true })`, and retry the request **once** (with `retried: true`).
- In `services/v1-live.service.ts`:
  - For dynamic channels (`channel.isDynamic === true` or `channel.id.startsWith("sports:")`), skip upstream probing and seal `{ dynamicSourceId: channel.id }` into the deferred entry token with `format: "hls"`.
  - Also pin `"Eventos en Vivo"` first in `getV1LiveChannelsPayload().categories`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/live-tv/token-and-rewriter.test.ts tests/live-tv/stream-route.test.ts tests/live-tv/v1-live-routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/token.ts lib/live-tv/manifest-rewriter.ts lib/live-tv/stream-handler.ts services/v1-live.service.ts tests/live-tv/token-and-rewriter.test.ts tests/live-tv/stream-route.test.ts tests/live-tv/v1-live-routes.test.ts
git commit -m "feat(live-tv): support deferred dynamic tokens and mid-match re-resolution"
```

---

### Task 9: Catalog Integration (`"Eventos en Vivo"` + 24/7 Backups/Resurrection) & UI

**Files:**
- Modify: `lib/live-tv/types.ts:25-61`
- Modify: `lib/live-tv/catalog.service.ts:19-183`
- Modify: `components/live-tv/LiveTvWorkspace.tsx:37-78`
- Create: `app/api/live/channels/route.ts` (lightweight cookie-authenticated endpoint returning `LiveCatalogResult` for Web 5-min silent refresh, reusing `verifyLiveSession`)
- Test: `tests/live-tv/catalog.service.test.ts`

**Interfaces:**
- Consumes: `SportsLiveService` (Task 7), `matchSportsSourceToCatalogChannel` (Task 5), `loadLiveCatalogConfig` (`lib/live-tv/catalog/schema.ts`).
- Produces in `lib/live-tv/types.ts`:
  - `PublicLiveChannel` extended with optional `startsAt?: string; isDynamic?: boolean;`
  - `PublicLiveChannelSource` extended with optional `label?: string; isDynamic?: boolean;`
  - `LiveChannel` extended with optional `isDynamic?: boolean;`

- [ ] **Step 1: Write failing tests in `tests/live-tv/catalog.service.test.ts`**

1. `merges active sports events at the top under "Eventos en Vivo" with startsAt and dynamic sources`.
2. `appends matching dynamic sports sources as backup signals to existing 24/7 Deportes channels`.
3. `resurrects missing 24/7 Deportes channels from live-catalog.default.json when an active dynamic sports source matches them (e.g. DAZN LaLiga)`.
4. `fails open and returns 24/7 channels intact when SportsLiveService throws (Review Focus #5)`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog.service.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement catalog merging, `/api/live/channels`, and `LiveTvWorkspace` updates**

- In `lib/live-tv/catalog.service.ts`:
  - Inject optional `sportsService` and `loadCatalogConfig` into `LiveCatalogServiceOptions`.
  - In `getPublicCatalog()`:
    - Fetch `sportsService.getActiveEvents()` inside `try/catch` (fail-open; push warning to `partialErrors` on failure).
    - Prepend active events as `PublicLiveChannel` items with `group: "Eventos en Vivo"`, `isDynamic: true`, `startsAt: event.startsAt`, and `sources` pointing to `/api/live/stream?channelId=<source.id>`.
    - Match event sources via `matchSportsSourceToCatalogChannel`: append as backup `PublicLiveChannelSource` to existing 24/7 `Deportes` channels, or synthesize missing `Deportes` channels from `live-catalog.default.json`.
  - In `getChannelById(channelId)`: if not found in M3U catalog, check `sportsService.getSourceRefById(channelId)` and return a dynamic `LiveChannel` (`isDynamic: true`).
- Create `app/api/live/channels/route.ts` (`GET`, authenticated via `verifyLiveSession`, returns `liveCatalogService.getPublicCatalog()` with `Cache-Control: no-store`).
- In `components/live-tv/LiveTvWorkspace.tsx`:
  - Hold `channels` in state initialized from `initialChannels` and poll `/api/live/channels` every `5 * 60 * 1000 ms` silently (updating `channels` without interrupting active playback).
  - Pin `"Eventos en Vivo"` first in `categories` before alphabetical sorting.
  - Initialize `activeChannelId` to the first non-dynamic 24/7 channel (`initialChannels.find((c) => !c.isDynamic)?.id ?? initialChannels[0]?.id ?? ""`) so landing on `/en-vivo` does not launch Playwright automatically.
  - Format `startsAt` (when present) in the browser's local timezone (e.g. `Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" })`) alongside event titles.

- [ ] **Step 4: Run full test suite, typecheck, and lint**

Run: `npm test`
Run: `npx tsc --noEmit`
Run: `npm run lint`
Expected: All PASS with zero errors.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/types.ts lib/live-tv/catalog.service.ts app/api/live/channels/route.ts components/live-tv/LiveTvWorkspace.tsx tests/live-tv/catalog.service.test.ts
git commit -m "feat(live-tv): integrate live sports events group, 24/7 backups, and workspace refresh"
```
