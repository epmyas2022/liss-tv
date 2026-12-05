# Curated Live TV Catalog & Weekly Maintenance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a declarative curated Live TV catalog (`config/live-catalog.default.json` + optional `data/live-catalog.json` override) and a Dokploy-schedulable maintenance CLI (`npm run live:maintain`) that produces one deduplicated, HD-prioritized, Latino/El Salvador consolidated playlist at `data/canales.m3u`.

**Architecture:** Extend `lib/live-tv/prober.ts` to extract real HLS `RESOLUTION`/`BANDWIDTH` from master playlists, add a `CuratedUrlDiscovery` strategy to `lib/live-tv/discovery/`, and introduce a modular `lib/live-tv/catalog/` pipeline (schema validator, Latino/Spain filter, token-boundary alias matcher, HD-first ranker, and atomic maintainer with degradation guardrails) invoked by `scripts/maintain-m3u.ts` and bundled via `esbuild` into `dist/maintain-m3u.js`.

**Tech Stack:** TypeScript (`strict`), Node.js (`node:test`, `node:assert/strict`, `node:fs/promises`), Next.js standalone Docker image, `esbuild`, existing `lib/live-tv/` parser/prober/serializer/discovery modules.

**Spec:** [docs/superpowers/specs/2026-12-05-live-catalog-maintenance-design.md](../specs/2026-12-05-live-catalog-maintenance-design.md)

## Global Constraints

- Follow `AGENTS.md`: TypeScript `strict`, zero `any`, Strategy pattern for discovery (`PlaylistDiscoveryStrategy` + `DiscoveryRegistry`), small single-responsibility modules, runtime validation for catalog JSON, no live network calls in unit tests.
- Preserve backward compatibility for existing `npm run live:clean` and `npm run live:discover` scripts and their tests.
- Do not add `instrumentation.ts` scheduling (user chose Dokploy native Schedules).
- Production Docker image (`.docker/Dockerfile`) must include `config/live-catalog.default.json`, `dist/maintain-m3u.js`, and `scripts/run-maintain-m3u.cjs`.
- All unit tests run via `npm test` (`node --import ./tests/register.mjs --test tests/**/*.test.ts tests/**/**/*.test.ts`), lint via `npm run lint`, and type-check via `npx tsc --noEmit`.

## Review Focus

1. **Master playlist with dead highest variant:** An HLS master playlist lists a dead `1080p` variant and a working `720p` variant — prober should fall back to the next highest working variant rather than falsely marking the channel dead (pinned in Task 1).
2. **Numeric channel collision (`ESPN` vs `ESPN 2`, `HBO` vs `HBO 2`, `Canal 2` vs `Canal 21`):** Token-boundary matching must prevent `ESPN 2 HD` from matching `espn` and prevent `Canal 21` from matching `canal-2-sv` (pinned in Task 3).
3. **Lying "HD" stream names:** A channel named `"HBO FHD 1080p"` whose probed HLS master playlist only offers `480p` must lose to `"HBO"` whose probed HLS master playlist offers `1080p` (pinned in Task 4).
4. **Partial outage during Sunday Dokploy run:** If the previous `data/canales.m3u` had 20 channels and a flaky network run yields only 4 alive channels (< 30%), `maintainLiveCatalog` must refuse to overwrite `data/canales.m3u` and throw unless `force: true` (pinned in Task 5).
5. **Malformed or missing `data/live-catalog.json`:** Missing `data/live-catalog.json` must silently fall back to `config/live-catalog.default.json`, whereas an existing but malformed `data/live-catalog.json` must fail fast with a descriptive validation error instead of silently ignoring the user's edits (pinned in Task 2).

---

## File Structure Map

- Modify: `lib/live-tv/types.ts` — optional `resolutionHeight?: number` and `bandwidth?: number` on `ChannelProbeResult`
- Modify: `lib/live-tv/prober.ts` — parse `#EXT-X-STREAM-INF` variants, probe highest-resolution viable variant, report `resolutionHeight` & `bandwidth`
- Create: `lib/live-tv/catalog/schema.ts` — catalog interfaces, strict runtime validator, and fallback loader
- Create: `config/live-catalog.default.json` — default curated catalog (El Salvador + Deportes + Cine y Series + Entretenimiento/Documentales + Infantiles conocidos + curated URLs + GitHub queries)
- Create: `lib/live-tv/catalog/language-filter.ts` — Latino/Spanish region filter & affinity scorer
- Create: `lib/live-tv/catalog/matcher.ts` — channel name normalization & token-boundary alias matcher
- Create: `lib/live-tv/catalog/quality.ts` — quality tier classification combining probed resolution and name hints
- Create: `lib/live-tv/catalog/ranker.ts` — HD/Latino/format/latency candidate ranker & canonical M3U entry builder
- Create: `lib/live-tv/discovery/curated-url.discovery.ts` — `PlaylistDiscoveryStrategy` for catalog `curatedUrls`
- Create: `lib/live-tv/catalog/maintainer.ts` — end-to-end maintenance orchestrator (seed ingestion, discovery, pre-probe filtering, smart probing, ranking, guardrails, atomic write, JSON report)
- Create: `scripts/maintain-m3u.ts` & `scripts/run-maintain-m3u.cjs` — CLI wrapper & runner
- Modify: `package.json` & `.docker/Dockerfile` — `live:maintain` script, `esbuild` bundle target, copy `config/` into Docker runner stage
- Tests: `tests/live-tv/prober.test.ts`, `tests/live-tv/catalog-schema.test.ts`, `tests/live-tv/catalog-matcher.test.ts`, `tests/live-tv/catalog-ranker.test.ts`, `tests/live-tv/catalog-maintainer.test.ts`, `tests/live-tv/maintain-cli.test.ts`

---

### Task 1: HLS Master Playlist Resolution & Bandwidth Extraction in Prober

**Files:**
- Modify: `lib/live-tv/types.ts:66-74`
- Modify: `lib/live-tv/prober.ts:83-103, 343-478`
- Test: `tests/live-tv/prober.test.ts`

**Interfaces:**
- Consumes: existing `RawM3uEntry`, `ProbeOptions`, `resolveUrl` from `@/utils/m3u8`
- Produces:
  - `ChannelProbeResult` in `lib/live-tv/types.ts` extended with optional `resolutionHeight?: number` and `bandwidth?: number`
  - `parseMasterVariants(body: string, baseUrl: string): Array<{ url: string; resolutionHeight?: number; bandwidth?: number }>` (exported helper in `lib/live-tv/prober.ts`)
  - `probeChannel(entry: RawM3uEntry, options?: ProbeOptions): Promise<ChannelProbeResult>` populating `resolutionHeight` and `bandwidth` for HLS master playlists and falling back to the next highest variant if the top variant fails

- [ ] **Step 1: Write the failing tests in `tests/live-tv/prober.test.ts`**

Add tests inside the existing `describe("probeChannel & probeChannels", ...)` block:

```ts
it("picks the highest-resolution HLS master variant and reports resolutionHeight & bandwidth", async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === "https://tv.example/master.m3u8") {
      return new Response(
        [
          "#EXTM3U",
          "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360",
          "low.m3u8",
          "#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080",
          "high.m3u8",
          "#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720",
          "mid.m3u8",
        ].join("\n"),
        { status: 200 },
      );
    }
    if (url === "https://tv.example/high.m3u8") {
      return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg.ts\n", { status: 200 });
    }
    if (url === "https://tv.example/seg.ts") {
      return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const result = await probeChannel(makeEntry("https://tv.example/master.m3u8"), {
    fetchFn: fakeFetch,
    verifySegment: true,
  });
  assert.equal(result.alive, true);
  assert.equal(result.resolutionHeight, 1080);
  assert.equal(result.bandwidth, 4_500_000);
});

it("falls back to next highest HLS variant when the top variant returns HTTP error", async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === "https://tv.example/master.m3u8") {
      return new Response(
        [
          "#EXTM3U",
          "#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080",
          "dead-1080.m3u8",
          "#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720",
          "alive-720.m3u8",
        ].join("\n"),
        { status: 200 },
      );
    }
    if (url === "https://tv.example/dead-1080.m3u8") {
      return new Response("gone", { status: 404 });
    }
    if (url === "https://tv.example/alive-720.m3u8") {
      return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg720.ts\n", { status: 200 });
    }
    if (url === "https://tv.example/seg720.ts") {
      return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const result = await probeChannel(makeEntry("https://tv.example/master.m3u8"), {
    fetchFn: fakeFetch,
    verifySegment: true,
  });
  assert.equal(result.alive, true);
  assert.equal(result.resolutionHeight, 720);
  assert.equal(result.bandwidth, 2_500_000);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/prober.test.ts`
Expected: FAIL because `resolutionHeight` and `bandwidth` are undefined and `probeChannel` only probes the first variant.

- [ ] **Step 3: Implement variant parsing and fallback in `lib/live-tv/types.ts` and `lib/live-tv/prober.ts`**

1. In `lib/live-tv/types.ts`, add `resolutionHeight?: number;` and `bandwidth?: number;` to `ChannelProbeResult`.
2. In `lib/live-tv/prober.ts`, export `parseMasterVariants(body: string, baseUrl: string): Array<{ url: string; resolutionHeight?: number; bandwidth?: number }>` that pairs each `#EXT-X-STREAM-INF:` line with the next non-comment URI line, extracts `RESOLUTION=\d+x(\d+)` and `BANDWIDTH=(\d+)`, and sorts variants descending by `resolutionHeight ?? -1`, then `bandwidth ?? -1`.
3. Update `probeChannel` master-playlist handling to iterate sorted variants (up to 3 attempts so dead lists don't stall), picking the first variant that returns a valid HLS media playlist and attaching its `resolutionHeight` and `bandwidth` via `makeAliveOrSlow`. If all attempted variants fail, return `dead_variant` with the last failure reason/status.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/live-tv/prober.test.ts`
Expected: PASS (all existing + new prober tests green).

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/types.ts lib/live-tv/prober.ts tests/live-tv/prober.test.ts
git commit -m "feat(live-tv): extract HLS master resolution and bandwidth in prober"
```

---

### Task 2: Catalog Schema, Loader & Default Curated Catalog

**Files:**
- Create: `lib/live-tv/catalog/schema.ts`
- Create: `config/live-catalog.default.json`
- Test: `tests/live-tv/catalog-schema.test.ts`

**Interfaces:**
- Consumes: `node:fs/promises`, `node:path`
- Produces in `lib/live-tv/catalog/schema.ts`:
  - `CuratedSourceDef`: `{ name: string; url: string; regionHint?: string }`
  - `GitHubQueryDef`: `{ query: string; days?: number; maxRepos?: number; maxFiles?: number }`
  - `CatalogChannelDef`: `{ id: string; name: string; group: string; aliases: string[]; excludeAliases?: string[]; allowSpain?: boolean; logo?: string }`
  - `LiveCatalogConfig`: `{ version: 1; sources: { curatedUrls: CuratedSourceDef[]; githubQueries: GitHubQueryDef[] }; globalExcludePatterns: string[]; channels: CatalogChannelDef[] }`
  - `parseLiveCatalogConfig(raw: unknown): LiveCatalogConfig` (throws descriptive `Error` on invalid shape, missing fields, duplicate channel `id`s, or empty `aliases`)
  - `loadLiveCatalogConfig(options?: { catalogPath?: string; cwd?: string }): Promise<{ config: LiveCatalogConfig; sourcePath: string }>` (checks `catalogPath` if given -> `data/live-catalog.json` if it exists -> `config/live-catalog.default.json`; throws if an existing file has invalid JSON/schema)

- [ ] **Step 1: Write the failing tests in `tests/live-tv/catalog-schema.test.ts`**

```ts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  loadLiveCatalogConfig,
  parseLiveCatalogConfig,
} from "@/lib/live-tv/catalog/schema";

describe("LiveCatalogConfig schema & loader", () => {
  it("validates the shipped config/live-catalog.default.json with El Salvador, Deportes, Cine, Entretenimiento, and Infantiles", async () => {
    const raw = JSON.parse(
      await readFile(resolve(process.cwd(), "config/live-catalog.default.json"), "utf8"),
    );
    const config = parseLiveCatalogConfig(raw);
    assert.equal(config.version, 1);
    assert.ok(config.channels.length >= 60, "default catalog should contain at least 60 curated cable/SV channels");
    const ids = new Set(config.channels.map((c) => c.id));
    for (const required of ["hbo", "multipremier", "espn", "fox-sports", "sky-sports", "canal-2-sv"]) {
      assert.ok(ids.has(required), `missing required channel id: ${required}`);
    }
  });

  it("rejects duplicate channel ids and empty aliases", () => {
    assert.throws(() =>
      parseLiveCatalogConfig({
        version: 1,
        sources: { curatedUrls: [], githubQueries: [] },
        globalExcludePatterns: [],
        channels: [
          { id: "hbo", name: "HBO", group: "Cine", aliases: ["hbo"] },
          { id: "hbo", name: "HBO Dup", group: "Cine", aliases: ["hbo"] },
        ],
      }),
    );
    assert.throws(() =>
      parseLiveCatalogConfig({
        version: 1,
        sources: { curatedUrls: [], githubQueries: [] },
        globalExcludePatterns: [],
        channels: [{ id: "hbo", name: "HBO", group: "Cine", aliases: [] }],
      }),
    );
  });

  it("falls back to config/live-catalog.default.json when data/live-catalog.json is missing, and fails fast if data/live-catalog.json is malformed", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "liss-catalog-"));
    try {
      await mkdir(join(tempDir, "config"), { recursive: true });
      await mkdir(join(tempDir, "data"), { recursive: true });
      const valid = JSON.stringify({
        version: 1,
        sources: { curatedUrls: [], githubQueries: [] },
        globalExcludePatterns: [],
        channels: [{ id: "hbo", name: "HBO", group: "Cine", aliases: ["hbo"] }],
      });
      await writeFile(join(tempDir, "config", "live-catalog.default.json"), valid, "utf8");

      const fallback = await loadLiveCatalogConfig({ cwd: tempDir });
      assert.ok(fallback.sourcePath.endsWith("live-catalog.default.json"));

      await writeFile(join(tempDir, "data", "live-catalog.json"), "{ invalid json", "utf8");
      await assert.rejects(() => loadLiveCatalogConfig({ cwd: tempDir }));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog-schema.test.ts`
Expected: FAIL with module not found for `@/lib/live-tv/catalog/schema`.

- [ ] **Step 3: Implement `lib/live-tv/catalog/schema.ts` and author `config/live-catalog.default.json`**

1. Implement strict runtime validation in `lib/live-tv/catalog/schema.ts` (no `any`; narrow `unknown` fields cleanly; verify `version === 1`, unique non-empty channel `id`s, non-empty `aliases`, valid `http(s)` URLs in `curatedUrls`).
2. Create `config/live-catalog.default.json` with:
   - `sources.curatedUrls`: reliable public `iptv-org` El Salvador (`countries/sv.m3u`) and Spanish language (`languages/spa.m3u`) playlists.
   - `sources.githubQueries`: targeted queries (`"el salvador"`, `"latino"`, `"deportes latino"`, `"hbo latino"`, `"sky sports"`).
   - `globalExcludePatterns`: Spain & non-Spanish tokens (`españa`, `espana`, `spain`, `movistar`, `brasil`, `brazil`, `portugal`, `germany`, `deutsch`, `france`, `italy`, `italia`, `macedonia`, `australia`, `poland`, `polska`, `turkey`, `arabic`, `russia`, `india`, `japan`, `korea`, `china`, `uk`, `usa english`).
   - `channels` (~70–90 well-known channels in clean group order):
     - **El Salvador:** `canal-2-sv`, `canal-4-sv`, `canal-6-sv`, `canal-10-sv`, `canal-12-sv`, `canal-19-sv`, `canal-21-sv`, `canal-33-sv`, `tcs-plus-sv`, `megavision-sv`, `agape-tv-sv`
     - **Deportes:** `espn`, `espn-2`, `espn-3`, `espn-4`, `espn-5`, `espn-6`, `espn-7`, `espn-deportes`, `fox-sports`, `fox-sports-2`, `fox-sports-3`, `fox-sports-premium`, `sky-sports`, `sky-sports-laliga`, `sky-sports-f1`, `tudn`, `claro-sports`, `tnt-sports`, `tyc-sports`, `dsports`, `dsports-2`, `win-sports`, `goltv`, `bein-sports-espanol`
     - **Cine y Series:** `hbo`, `hbo-2`, `hbo-plus`, `hbo-family`, `hbo-signature`, `hbo-mundi`, `hbo-pop`, `hbo-xtreme`, `multipremier`, `cinemax`, `tnt`, `tnt-series`, `warner-channel`, `star-channel`, `cinecanal`, `universal-tv`, `studio-universal`, `universal-premiere`, `universal-cinema`, `axn`, `space`, `sony-channel`, `fx`, `golden`, `golden-plus`, `golden-edge`, `amc`, `paramount-network`, `syfy`, `de-pelicula`, `film-and-arts`, `europa-europa`, `tcm`
     - **Entretenimiento:** `discovery-channel`, `discovery-hh`, `discovery-turbo`, `discovery-science`, `discovery-id`, `animal-planet`, `natgeo`, `history`, `history-2`, `ae`, `tlc`, `comedy-central`, `distrito-comedia`, `las-estrellas`, `telemundo`, `univision`, `mtv`, `e-entertainment`, `el-gourmet`, `lifetime`, `tbs`
     - **Infantiles:** `cartoon-network`, `disney-channel`, `disney-jr`, `nickelodeon`, `nick-jr`, `discovery-kids`, `cartoonito`, `tooncast`
     - **Noticias:** `cnn-espanol`, `telemundo-noticias`, `dw-espanol`, `france-24-espanol`

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog-schema.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/catalog/schema.ts config/live-catalog.default.json tests/live-tv/catalog-schema.test.ts
git commit -m "feat(live-tv): add declarative live catalog schema and curated default catalog"
```

---

### Task 3: Latino Language/Region Filter & Canonical Channel Matcher

**Files:**
- Create: `lib/live-tv/catalog/language-filter.ts`
- Create: `lib/live-tv/catalog/matcher.ts`
- Test: `tests/live-tv/catalog-matcher.test.ts`

**Interfaces:**
- Consumes: `RawM3uEntry` from `@/lib/live-tv/types`, `repairMojibake` from `@/lib/live-tv/encoding`, `LiveCatalogConfig` & `CatalogChannelDef` from `@/lib/live-tv/catalog/schema`
- Produces:
  - In `lib/live-tv/catalog/language-filter.ts`:
    - `LatinoFilterResult`: `{ allowed: boolean; affinityScore: number; reason?: string }`
    - `evaluateLatinoFilter(entry: RawM3uEntry, globalExcludePatterns: string[], options?: { allowSpain?: boolean }): LatinoFilterResult`
  - In `lib/live-tv/catalog/matcher.ts`:
    - `CatalogMatchResult`: `{ channel: CatalogChannelDef; affinityScore: number; matchedAlias: string }`
    - `normalizeChannelName(raw: string): string`
    - `matchCatalogChannel(entry: RawM3uEntry, catalog: LiveCatalogConfig): CatalogMatchResult | null`

- [ ] **Step 1: Write the failing tests in `tests/live-tv/catalog-matcher.test.ts`**

```ts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateLatinoFilter } from "@/lib/live-tv/catalog/language-filter";
import { matchCatalogChannel, normalizeChannelName } from "@/lib/live-tv/catalog/matcher";
import type { LiveCatalogConfig } from "@/lib/live-tv/catalog/schema";
import type { RawM3uEntry } from "@/lib/live-tv/types";

const makeEntry = (overrides: Partial<RawM3uEntry>): RawM3uEntry => ({
  name: "Test",
  url: "https://example.com/live.m3u8",
  group: "General",
  headers: {},
  rawExtinfAttributes: {},
  rawVlcOpts: [],
  ...overrides,
});

const sampleCatalog: LiveCatalogConfig = {
  version: 1,
  sources: { curatedUrls: [], githubQueries: [] },
  globalExcludePatterns: ["españa", "spain", "movistar", "brasil", "macedonia", "australia", "germany"],
  channels: [
    { id: "canal-2-sv", name: "Canal 2", group: "El Salvador", aliases: ["canal 2", "tcs canal 2"] },
    { id: "canal-21-sv", name: "Canal 21", group: "El Salvador", aliases: ["canal 21", "megavision canal 21"] },
    { id: "espn", name: "ESPN", group: "Deportes", aliases: ["espn", "espn latino", "espn sur", "espn norte"] },
    { id: "espn-2", name: "ESPN 2", group: "Deportes", aliases: ["espn 2", "espn2"] },
    { id: "hbo", name: "HBO", group: "Cine y Series", aliases: ["hbo", "hbo latino", "hbo este"] },
    { id: "hbo-2", name: "HBO 2", group: "Cine y Series", aliases: ["hbo 2", "hbo2"] },
    { id: "sky-sports", name: "Sky Sports", group: "Deportes", aliases: ["sky sports", "sky sport laliga"], allowSpain: false },
  ],
};

describe("catalog language filter & matcher", () => {
  it("normalizes quality tags, brackets, emojis, accents, and leading channel numbers", () => {
    assert.equal(normalizeChannelName("228 | HBO Latino (1080p) FHD [Not 24/7] 🎬"), "hbo latino");
    assert.equal(normalizeChannelName("ESPN 2 HD (720p)"), "espn 2");
  });

  it("prevents numeric collisions between ESPN vs ESPN 2, HBO vs HBO 2, and Canal 2 vs Canal 21", () => {
    assert.equal(matchCatalogChannel(makeEntry({ name: "ESPN 2 HD (1080p)" }), sampleCatalog)?.channel.id, "espn-2");
    assert.equal(matchCatalogChannel(makeEntry({ name: "ESPN Latino HD" }), sampleCatalog)?.channel.id, "espn");
    assert.equal(matchCatalogChannel(makeEntry({ name: "HBO 2 (720p)" }), sampleCatalog)?.channel.id, "hbo-2");
    assert.equal(matchCatalogChannel(makeEntry({ name: "Canal 21 El Salvador" }), sampleCatalog)?.channel.id, "canal-21-sv");
    assert.equal(matchCatalogChannel(makeEntry({ name: "Canal 2 TCS" }), sampleCatalog)?.channel.id, "canal-2-sv");
  });

  it("rejects Spain (.es / España) and non-Spanish feeds while boosting Latino/El Salvador feeds", () => {
    assert.equal(
      evaluateLatinoFilter(makeEntry({ name: "HBO España HD", tvgId: "HBO.es@HD" }), sampleCatalog.globalExcludePatterns).allowed,
      false,
    );
    assert.equal(
      evaluateLatinoFilter(makeEntry({ name: "Sky Folk TV", tvgId: "SkyFolkTV.mk@SD" }), sampleCatalog.globalExcludePatterns).allowed,
      false,
    );
    assert.equal(
      evaluateLatinoFilter(makeEntry({ name: "Sky Sport Bundesliga 1", group: "DE Sports" }), sampleCatalog.globalExcludePatterns).allowed,
      false,
    );
    const latam = evaluateLatinoFilter(
      makeEntry({ name: "HBO Latino HD", tvgId: "HBO.mx@HD", group: "Cine Latino" }),
      sampleCatalog.globalExcludePatterns,
    );
    const neutral = evaluateLatinoFilter(
      makeEntry({ name: "HBO HD", group: "Cine" }),
      sampleCatalog.globalExcludePatterns,
    );
    assert.equal(latam.allowed, true);
    assert.equal(neutral.allowed, true);
    assert.ok(latam.affinityScore > neutral.affinityScore);
  });

  it("returns null for uncatalogued channels", () => {
    assert.equal(matchCatalogChannel(makeEntry({ name: "Random Local TV Ecuador" }), sampleCatalog), null);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog-matcher.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `lib/live-tv/catalog/language-filter.ts` and `lib/live-tv/catalog/matcher.ts`**

1. `evaluateLatinoFilter`:
   - Inspects `entry.name`, `entry.tvgId`, `entry.tvgName`, `entry.group`, and `entry.url`.
   - Rejects non-Latino `tvg-id` country TLDs (e.g. `.es`, `.br`, `.pt`, `.de`, `.uk`, `.fr`, `.it`, `.mk`, `.au`, `.nz`, `.pl`, `.ru`, `.tr`, `.in`, `.jp`, `.kr`, `.cn`) unless `allowSpain` is true for `.es`.
   - Rejects matches against `globalExcludePatterns` and foreign region prefixes (`DE:`, `UK:`, `FR:`, `BR:`, `PT:`, `ES:` when `!allowSpain`, `Bundelisga` / `Bundesliga` etc.).
   - Scores `affinityScore`: `3` for El Salvador (`.sv`, `el salvador`, `salvador`, `tcs`), `2` for explicit LatAm (`latino`, `latam`, `espanol`, `español`, `.mx`, `.co`, `.ar`, `.cl`, `.pe`, `.gt`, `.hn`, `.cr`, `.pa`, `.ec`, `.ve`, `.uy`, `.py`, `.bo`, `.do`), `1` for neutral Spanish/untagged.
2. `normalizeChannelName`:
   - Applies `repairMojibake`, NFKD accent stripping, lowercasing, removes leading numeric prefixes (`^\d+\s*[|:\-.]\s*`), bracketed tags (`[.*?]`, `\(.*?\)`), quality suffixes (`\b(4k|uhd|fhd|full\s*hd|hd|sd|hq|lq|hevc|h\.?265|h\.?264|60fps|50fps|\d{3,4}p)\b`), emojis/punctuation, and collapses whitespace.
3. `matchCatalogChannel`:
   - Normalizes `entry.name` (and `entry.tvgName` if present).
   - Evaluates candidate channels preferring **exact normalized equality** first, then **longest alias token-boundary match** where no trailing numeral/discriminator breaks identity (e.g., alias `"espn"` must NOT match `"espn 2"` or `"espn deportes"`, and `"canal 2"` must NOT match `"canal 21"`).
   - Checks `channel.excludeAliases` and `evaluateLatinoFilter(entry, catalog.globalExcludePatterns, { allowSpain: channel.allowSpain })`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog-matcher.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/catalog/language-filter.ts lib/live-tv/catalog/matcher.ts tests/live-tv/catalog-matcher.test.ts
git commit -m "feat(live-tv): add Latino region filter and collision-safe catalog matcher"
```

---

### Task 4: Quality Tier Inference & HD-First Deduplicating Candidate Ranker

**Files:**
- Create: `lib/live-tv/catalog/quality.ts`
- Create: `lib/live-tv/catalog/ranker.ts`
- Test: `tests/live-tv/catalog-ranker.test.ts`

**Interfaces:**
- Consumes: `ChannelProbeResult`, `RawM3uEntry` from `@/lib/live-tv/types`; `CatalogChannelDef` from `@/lib/live-tv/catalog/schema`
- Produces:
  - In `lib/live-tv/catalog/quality.ts`:
    - `QualityTier = "4k" | "fhd" | "hd" | "unknown" | "sd"`
    - `inferNameResolutionHeight(entry: RawM3uEntry): number | undefined`
    - `resolveEffectiveHeight(entry: RawM3uEntry, probedHeight?: number): number | undefined`
    - `classifyQualityTier(height?: number): QualityTier`
    - `qualityTierRank(tier: QualityTier): number` (`4k=4, fhd=3, hd=2, unknown=1, sd=0`)
  - In `lib/live-tv/catalog/ranker.ts`:
    - `ProbedCatalogCandidate`: `{ probe: ChannelProbeResult; affinityScore: number; fromSeed: boolean }`
    - `RankedWinner`: `{ candidate: ProbedCatalogCandidate; effectiveHeight?: number; tier: QualityTier }`
    - `selectBestCandidate(candidates: ProbedCatalogCandidate[]): RankedWinner | null`
    - `buildCanonicalOutputEntry(channel: CatalogChannelDef, winner: RankedWinner): RawM3uEntry`

- [ ] **Step 1: Write the failing tests in `tests/live-tv/catalog-ranker.test.ts`**

```ts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyQualityTier, inferNameResolutionHeight, resolveEffectiveHeight } from "@/lib/live-tv/catalog/quality";
import { buildCanonicalOutputEntry, selectBestCandidate, type ProbedCatalogCandidate } from "@/lib/live-tv/catalog/ranker";
import type { CatalogChannelDef } from "@/lib/live-tv/catalog/schema";
import type { ChannelProbeResult, RawM3uEntry } from "@/lib/live-tv/types";

const makeCandidate = (
  name: string,
  url: string,
  overrides: Partial<ChannelProbeResult> & { affinityScore?: number; fromSeed?: boolean } = {},
): ProbedCatalogCandidate => {
  const entry: RawM3uEntry = {
    name,
    url,
    group: "Cine",
    logo: "https://logo.example/hbo.png",
    headers: {},
    rawExtinfAttributes: {},
    rawVlcOpts: [],
  };
  return {
    affinityScore: overrides.affinityScore ?? 2,
    fromSeed: overrides.fromSeed ?? false,
    probe: {
      entry,
      alive: overrides.alive ?? true,
      status: overrides.status ?? "alive",
      format: overrides.format ?? "hls",
      durationMs: overrides.durationMs ?? 400,
      resolutionHeight: overrides.resolutionHeight,
      bandwidth: overrides.bandwidth,
    },
  };
};

describe("quality & HD-first candidate ranker", () => {
  it("trusts probed resolutionHeight over misleading HD/FHD labels in channel name", () => {
    const lyingHd = makeCandidate("HBO FHD 1080p", "https://a.example/fake.m3u8", {
      resolutionHeight: 480,
      durationMs: 120,
    });
    const realHd = makeCandidate("HBO", "https://b.example/real.m3u8", {
      resolutionHeight: 1080,
      durationMs: 600,
    });
    const winner = selectBestCandidate([lyingHd, realHd]);
    assert.equal(winner?.candidate.probe.entry.url, "https://b.example/real.m3u8");
    assert.equal(winner?.tier, "fhd");
  });

  it("ranks Latino affinity > quality tier > HLS over MPEG-TS > lowest latency, ignoring dead streams", () => {
    const dead4k = makeCandidate("HBO 4K", "https://dead.example/4k.m3u8", {
      alive: false,
      status: "timeout",
      resolutionHeight: 2160,
    });
    const mpegts1080 = makeCandidate("HBO HD", "https://ts.example/live.ts", {
      format: "mpegts",
      resolutionHeight: 1080,
      durationMs: 100,
    });
    const hls1080Slow = makeCandidate("HBO HD", "https://hls-slow.example/live.m3u8", {
      format: "hls",
      resolutionHeight: 1080,
      durationMs: 900,
    });
    const hls1080Fast = makeCandidate("HBO HD", "https://hls-fast.example/live.m3u8", {
      format: "hls",
      resolutionHeight: 1080,
      durationMs: 250,
    });

    const winner = selectBestCandidate([dead4k, mpegts1080, hls1080Slow, hls1080Fast]);
    assert.equal(winner?.candidate.probe.entry.url, "https://hls-fast.example/live.m3u8");
  });

  it("builds a clean canonical M3U entry preserving catalog name, group, and preferred logo", () => {
    const channel: CatalogChannelDef = {
      id: "hbo",
      name: "HBO",
      group: "Cine y Series",
      aliases: ["hbo"],
      logo: "https://preferred.example/hbo.png",
    };
    const winner = selectBestCandidate([
      makeCandidate("HBO Latino (1080p)", "https://hls.example/hbo.m3u8", { resolutionHeight: 1080 }),
    ]);
    assert.ok(winner);
    const entry = buildCanonicalOutputEntry(channel, winner);
    assert.equal(entry.name, "HBO");
    assert.equal(entry.group, "Cine y Series");
    assert.equal(entry.logo, "https://preferred.example/hbo.png");
    assert.equal(entry.url, "https://hls.example/hbo.m3u8");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog-ranker.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `lib/live-tv/catalog/quality.ts` and `lib/live-tv/catalog/ranker.ts`**

1. `inferNameResolutionHeight`: checks `entry.name` and `entry.tvgId` for `2160p|4k|uhd` (2160), `1080p|fhd|full\s*hd` (1080), `720p|@hd|\bhd\b` (720), `576p|480p|@sd|\bsd\b` (480), `360p|240p` (360).
2. `resolveEffectiveHeight`: returns `probedHeight` if positive finite number, else `inferNameResolutionHeight(entry)`.
3. `selectBestCandidate`: filters `probe.alive === true`, sorts by `(affinityScore desc, qualityTierRank desc, effectiveHeight ?? 0 desc, format === "hls" ? 1 : 0 desc, durationMs asc)`.
4. `buildCanonicalOutputEntry`: emits `RawM3uEntry` with `name: channel.name`, `group: channel.group`, `tvgId: winner.probe.entry.tvgId ?? channel.id`, `tvgName: channel.name`, `logo: channel.logo ?? winner.probe.entry.logo`, and `url`, `headers`, `rawVlcOpts` from the winning candidate.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog-ranker.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/catalog/quality.ts lib/live-tv/catalog/ranker.ts tests/live-tv/catalog-ranker.test.ts
git commit -m "feat(live-tv): add HD quality tier classifier and deduplicating candidate ranker"
```

---

### Task 5: `CuratedUrlDiscovery` Strategy & Core Maintainer Pipeline

**Files:**
- Create: `lib/live-tv/discovery/curated-url.discovery.ts`
- Create: `lib/live-tv/catalog/maintainer.ts`
- Test: `tests/live-tv/catalog-maintainer.test.ts`

**Interfaces:**
- Consumes:
  - `PlaylistDiscoveryStrategy`, `DiscoveredPlaylist`, `DiscoveryRegistry` from `@/lib/live-tv/discovery/`
  - `GitHubRepoDiscovery`, `GitHubCodeDiscovery` from `@/lib/live-tv/discovery/`
  - `loadLiveCatalogConfig`, `LiveCatalogConfig`, `CuratedSourceDef` from `@/lib/live-tv/catalog/schema`
  - `matchCatalogChannel` from `@/lib/live-tv/catalog/matcher`
  - `selectBestCandidate`, `buildCanonicalOutputEntry` from `@/lib/live-tv/catalog/ranker`
  - `probeChannel` from `@/lib/live-tv/prober`, `parseM3u` from `@/lib/live-tv/parser`, `serializeM3u` from `@/lib/live-tv/serializer`, `isRadioEntry` from `@/lib/live-tv/radio-filter`
- Produces:
  - `CuratedUrlDiscovery` implementing `PlaylistDiscoveryStrategy` (`kind = "curated-url"`)
  - `MaintainOptions`: `{ catalogPath?: string; output: string; reportPath?: string; seedDir?: string; cleanOnly: boolean; force: boolean; minSurvivalRatio: number; concurrency: number; timeoutMs: number; maxLatencyMs?: number; maxCandidatesPerChannel: number; verifySegment: boolean; token?: string; cwd?: string }`
  - `MaintainSummary`: `{ catalogPath: string; output: string; reportPath?: string; playlistsDiscovered: number; playlistsLoaded: number; rawCandidates: number; matchedCandidates: number; probedCandidates: number; catalogTotal: number; foundTotal: number; foundHd: number; foundSd: number; foundUnknownQuality: number; keptFromPrevious: number; replacedDead: number; upgradedToHd: number; missingCount: number; missingChannels: Array<{ id: string; name: string; group: string }>; durationMs: number; warnings: string[] }`
  - `maintainLiveCatalog(options: MaintainOptions, deps?: MaintainDependencies): Promise<MaintainSummary>`

- [ ] **Step 1: Write the failing tests in `tests/live-tv/catalog-maintainer.test.ts`**

```ts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maintainLiveCatalog } from "@/lib/live-tv/catalog/maintainer";
import type { LiveCatalogConfig } from "@/lib/live-tv/catalog/schema";

describe("maintainLiveCatalog", () => {
  it("replaces dead channels, upgrades SD to HD, deduplicates, and writes consolidated M3U + report", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "liss-maintain-"));
    try {
      const catalogPath = join(tempDir, "catalog.json");
      const outputPath = join(tempDir, "canales.m3u");
      const reportPath = join(tempDir, "report.json");
      const catalog: LiveCatalogConfig = {
        version: 1,
        sources: {
          curatedUrls: [{ name: "LatAm", url: "https://src.example/latam.m3u" }],
          githubQueries: [],
        },
        globalExcludePatterns: ["españa", "macedonia"],
        channels: [
          { id: "hbo", name: "HBO", group: "Cine y Series", aliases: ["hbo", "hbo latino"] },
          { id: "espn", name: "ESPN", group: "Deportes", aliases: ["espn", "espn latino"] },
          { id: "missing-ch", name: "Multipremier", group: "Cine y Series", aliases: ["multipremier"] },
        ],
      };
      await writeFile(catalogPath, JSON.stringify(catalog), "utf8");
      await writeFile(
        outputPath,
        [
          "#EXTM3U",
          '#EXTINF:-1 group-title="Cine y Series",HBO',
          "https://old.example/hbo-sd.m3u8",
          '#EXTINF:-1 group-title="Deportes",ESPN',
          "https://old.example/espn-dead.m3u8",
        ].join("\n"),
        "utf8",
      );

      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://src.example/latam.m3u") {
          return new Response(
            [
              "#EXTM3U",
              '#EXTINF:-1 group-title="Cine",HBO Latino HD',
              "https://new.example/hbo-hd.m3u8",
              '#EXTINF:-1 group-title="Cine",HBO España HD',
              "https://es.example/hbo-es.m3u8",
              '#EXTINF:-1 group-title="Deportes",ESPN Latino (1080p)',
              "https://new.example/espn-hd.m3u8",
              '#EXTINF:-1 group-title="Otros",Random Unwanted Channel',
              "https://noise.example/random.m3u8",
            ].join("\n"),
            { status: 200 },
          );
        }
        if (url === "https://old.example/hbo-sd.m3u8") {
          return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x480\nvar.m3u8\n", { status: 200 });
        }
        if (url === "https://new.example/hbo-hd.m3u8" || url === "https://new.example/espn-hd.m3u8") {
          return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nvar.m3u8\n", { status: 200 });
        }
        if (url.endsWith("/var.m3u8")) {
          return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg.ts\n", { status: 200 });
        }
        if (url.endsWith("/seg.ts")) {
          return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
        }
        return new Response("dead", { status: 404 });
      };

      const summary = await maintainLiveCatalog(
        {
          catalogPath,
          output: outputPath,
          reportPath,
          cleanOnly: false,
          force: false,
          minSurvivalRatio: 0.3,
          concurrency: 4,
          timeoutMs: 3000,
          maxCandidatesPerChannel: 5,
          verifySegment: true,
        },
        { fetchFn: fakeFetch },
      );

      assert.equal(summary.foundTotal, 2);
      assert.equal(summary.foundHd, 2);
      assert.equal(summary.upgradedToHd, 1);
      assert.equal(summary.replacedDead, 1);
      assert.equal(summary.missingCount, 1);
      assert.equal(summary.missingChannels[0]?.id, "missing-ch");

      const written = await readFile(outputPath, "utf8");
      assert.ok(written.includes("https://new.example/hbo-hd.m3u8"));
      assert.ok(written.includes("https://new.example/espn-hd.m3u8"));
      assert.ok(!written.includes("random.m3u8"));
      assert.ok(!written.includes("hbo-es.m3u8"));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("aborts overwrite when survival drops below minSurvivalRatio unless force is true", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "liss-guard-"));
    try {
      const catalogPath = join(tempDir, "catalog.json");
      const outputPath = join(tempDir, "canales.m3u");
      const channels = Array.from({ length: 10 }, (_, idx) => ({
        id: `ch-${idx + 1}`,
        name: `Channel ${idx + 1}`,
        group: "Cine",
        aliases: [`channel ${idx + 1}`],
      }));
      await writeFile(
        catalogPath,
        JSON.stringify({
          version: 1,
          sources: { curatedUrls: [], githubQueries: [] },
          globalExcludePatterns: [],
          channels,
        }),
        "utf8",
      );
      const originalM3u = [
        "#EXTM3U",
        ...channels.flatMap((c) => [`#EXTINF:-1 group-title="Cine",${c.name}`, `https://old.example/${c.id}.m3u8`]),
      ].join("\n");
      await writeFile(outputPath, originalM3u, "utf8");

      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://old.example/ch-1.m3u8") {
          return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg.ts\n", { status: 200 });
        }
        if (url.endsWith("/seg.ts")) {
          return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
        }
        return new Response("down", { status: 503 });
      };

      await assert.rejects(() =>
        maintainLiveCatalog(
          {
            catalogPath,
            output: outputPath,
            cleanOnly: true,
            force: false,
            minSurvivalRatio: 0.3,
            concurrency: 4,
            timeoutMs: 2000,
            maxCandidatesPerChannel: 5,
            verifySegment: true,
          },
          { fetchFn: fakeFetch },
        ),
      );
      // Original file untouched
      assert.equal(await readFile(outputPath, "utf8"), originalM3u);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog-maintainer.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `lib/live-tv/discovery/curated-url.discovery.ts` and `lib/live-tv/catalog/maintainer.ts`**

1. `CuratedUrlDiscovery`: implements `PlaylistDiscoveryStrategy` (`kind = "curated-url"`), taking `CuratedSourceDef[]` in its constructor and returning `DiscoveredPlaylist[]` (`rawUrl: src.url`, `repo: "curated"`, `path: src.name`, `sourceKind: this.kind`).
2. `maintainLiveCatalog`:
   - Loads catalog via `loadLiveCatalogConfig`.
   - Ingests seed entries from existing `options.output` (if it exists) and, when `options.output` does not exist yet or `options.seedDir` is explicitly provided, reads `*.m3u` files from `seedDir` (default `data`).
   - If `!options.cleanOnly`, runs `CuratedUrlDiscovery` + `DiscoveryRegistry([GitHubRepoDiscovery, GitHubCodeDiscovery])` for each query in `catalog.sources.githubQueries`, deduplicates playlist URLs, downloads with size/timeout caps, and logs failures as `warnings` without aborting.
   - Pre-filters every raw entry through `isRadioEntry` and `matchCatalogChannel(entry, catalog)`, deduplicating candidate URLs per `channel.id`.
   - Sorts candidates per channel preliminarily (seed & higher affinity & higher name-inferred resolution first), caps at `maxCandidatesPerChannel`, and probes with `concurrency` worker pool (stopping extra candidate probes for a channel once an alive `affinityScore >= 2` + `resolutionHeight >= 1080` + `hls` candidate is confirmed).
   - Selects 1 winner per channel via `selectBestCandidate`, computes `keptFromPrevious`, `replacedDead`, `upgradedToHd`, `foundHd`, `foundSd`, `foundUnknownQuality`, and `missingChannels`.
   - Enforces guardrails when `!options.force`: if `previousCount > 0 && foundTotal === 0`, or `previousCount >= 10 && foundTotal / previousCount < options.minSurvivalRatio`, throws an error without touching `output`.
   - Atomically writes `serializeM3u(finalEntries)` to `output` and (when `reportPath` is set) writes formatted JSON summary to `reportPath`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/live-tv/catalog-maintainer.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/discovery/curated-url.discovery.ts lib/live-tv/catalog/maintainer.ts tests/live-tv/catalog-maintainer.test.ts
git commit -m "feat(live-tv): add curated URL discovery and weekly catalog maintainer pipeline"
```

---

### Task 6: CLI Entrypoint (`npm run live:maintain`), Build Scripts & Docker Integration

**Files:**
- Create: `scripts/maintain-m3u.ts`
- Create: `scripts/run-maintain-m3u.cjs`
- Modify: `package.json:5-15`
- Modify: `.docker/Dockerfile:54-61`
- Test: `tests/live-tv/maintain-cli.test.ts`

**Interfaces:**
- Consumes: `maintainLiveCatalog`, `MaintainOptions` from `@/lib/live-tv/catalog/maintainer`; `resolveGitHubToken` from `@/lib/live-tv/discovery/github-helpers`
- Produces:
  - `parseMaintainArgs(argv: string[]): MaintainCliOptions` in `scripts/maintain-m3u.ts` (defaults: `output = "data/canales.m3u"`, `reportPath = "data/live-maintenance-report.json"`, `minSurvivalRatio = 0.3`, `concurrency = 12`, `timeoutMs = 6000`, `maxLatencyMs = 4500`, `maxCandidatesPerChannel = 12`, `verifySegment = true`, `cleanOnly = false`, `force = false`)
  - `npm run live:maintain` in `package.json` invoking `node scripts/run-maintain-m3u.cjs`
  - `dist/maintain-m3u.js` built by `npm run build:scripts`
  - `COPY --from=builder /app/config ./config` in `.docker/Dockerfile`

- [ ] **Step 1: Write the failing test in `tests/live-tv/maintain-cli.test.ts`**

```ts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseMaintainArgs } from "@/scripts/maintain-m3u";

describe("maintain-m3u CLI arg parser", () => {
  it("applies Dokploy-ready defaults when called with no arguments", () => {
    const opts = parseMaintainArgs([]);
    assert.equal(opts.output, "data/canales.m3u");
    assert.equal(opts.reportPath, "data/live-maintenance-report.json");
    assert.equal(opts.minSurvivalRatio, 0.3);
    assert.equal(opts.cleanOnly, false);
    assert.equal(opts.force, false);
  });

  it("parses custom flags cleanly and rejects unknown flags", () => {
    const opts = parseMaintainArgs([
      "--catalog", "data/custom.json",
      "--output", "data/out.m3u",
      "--clean-only",
      "--force",
      "--min-survival-ratio", "0.5",
      "--max-candidates", "8",
    ]);
    assert.equal(opts.catalogPath, "data/custom.json");
    assert.equal(opts.output, "data/out.m3u");
    assert.equal(opts.cleanOnly, true);
    assert.equal(opts.force, true);
    assert.equal(opts.minSurvivalRatio, 0.5);
    assert.equal(opts.maxCandidatesPerChannel, 8);

    assert.throws(() => parseMaintainArgs(["--unknown-flag"]));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/maintain-cli.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `scripts/maintain-m3u.ts`, `scripts/run-maintain-m3u.cjs`, update `package.json` and `.docker/Dockerfile`**

1. Create `scripts/maintain-m3u.ts` following the exact structure of `scripts/discover-m3u.ts` (`USAGE_TEXT`, `parseMaintainArgs`, `runCli`, `isMainModule` guard) using `resolveGitHubToken(options.token, process.cwd())` and printing a concise summary (HD/SD/replaced/upgraded/missing).
2. Create `scripts/run-maintain-m3u.cjs` mirroring `scripts/run-clean-m3u.cjs` (`dist/maintain-m3u.js` preferred, fallback to `--import tests/register.mjs scripts/maintain-m3u.ts`).
3. Update `package.json`:
   - Add `"live:maintain": "node scripts/run-maintain-m3u.cjs"`
   - Append `&& esbuild scripts/maintain-m3u.ts --bundle --platform=node --format=cjs --packages=external --outfile=dist/maintain-m3u.js` to `"build:scripts"`.
4. Update `.docker/Dockerfile` runner stage to add `COPY --from=builder /app/config ./config`.

- [ ] **Step 4: Run full verification suite**

Run:
1. `npm test` — Expected: all tests PASS.
2. `npx tsc --noEmit` — Expected: exit 0, zero type errors.
3. `npm run lint` — Expected: exit 0, zero lint errors.
4. `npm run build:scripts` — Expected: creates `dist/maintain-m3u.js` cleanly.
5. `npm run live:maintain -- --help` — Expected: prints usage text and exits 0.

- [ ] **Step 5: Commit**

```bash
git add scripts/maintain-m3u.ts scripts/run-maintain-m3u.cjs package.json .docker/Dockerfile tests/live-tv/maintain-cli.test.ts
git commit -m "feat(live-tv): add live:maintain CLI, esbuild bundle, and Docker config copy"
```
