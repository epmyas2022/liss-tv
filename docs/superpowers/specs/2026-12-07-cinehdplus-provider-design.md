# CineHDPlus Provider Integration & New Shared HLS Extractors Design

**Date:** 2026-12-07  
**Status:** Approved  
**Size:** Project  
**Provider ID:** `cinehdplus`  
**Display Name:** `CineHDPlus`  
**Base URL:** `https://cinehdplus.stream`

---

## 1. Intent & The Why

Active providers in LissTV currently share a narrow set of video infrastructures: `megadede` and `pelismart` both resolve through `embed69` (`vimeos`, `streamwish`, `voe`, `vidhide`), `serieslan` depends exclusively on `vimeos.net` (which recently added a `pg_challenge` gate that broke `lamovie`), and `seriesmetro` depends exclusively on `fastream.to`. When a hoster is blocked by Cloudflare or gated behind a challenge, switching providers often hits the exact same failing video source.

This project adds **CineHDPlus (`https://cinehdplus.stream`)** as the first of two planned Spanish-Latino providers with **completely independent video sources** (`Pelis182` will follow as a separate project). Live verification confirmed that `cinehdplus.stream` serves clean SSR HTML (`200 OK`, zero Cloudflare challenges) for Spanish-Latino movies and series and resolves playable HLS streams through three sources not used anywhere in LissTV today:

1. **`dropload.io` (`dr0pstream.com` → `dropcdn.io` HLS)** via `playlatinsrc.co`
2. **`supervideo.tv` (`superplayer.ws` → `supercdn.ws` HLS)** via `playlatinsrc.co`
3. **`unlimplay.com` signed direct HLS (`cps.php?...&x=.m3u8`)** as a built-in fallback for both movies and series episodes

All three resolve over plain HTTP `fetch` (no FlareSolverr or Playwright) and integrate directly with `/api/video/m3u8`.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Add two reusable, provider-agnostic HLS hoster extractors in `strategies/_shared/extractors/`:**
   - `DroploadExtractor` (`dropload.extractor.ts`): matches `dropload`, `dr0pstream`, `dropcdn`; unpacks Dean Edwards P.A.C.K.E.R. payload via shared `unpackDeanEdwards` / `extractM3u8FromUnpacked`, filters `isDeadCdn`, accepts injectable `referer` and `fetchFn`.
   - `SupervideoExtractor` (`supervideo.extractor.ts`): matches `supervideo`, `superplayer`, `supercdn`; unpacks Dean Edwards P.A.C.K.E.R. payload via shared helpers, filters `isDeadCdn`, accepts injectable `referer` and `fetchFn`.
   - Export both from `strategies/_shared/extractors/index.ts` alongside a dedicated or opt-in extractor list without altering the priority/order of `DEFAULT_HOSTER_EXTRACTORS` used by Embed69/Cinecalidad providers.
2. **Implement isolated `strategies/cinehdplus/` provider (`GetAll`, `GetDetail`, `GetUrl`):**
   - `client.ts`: `CINEHDPLUS_BASE_URL`, `CineHdPlusError`, `cineHdPlusFetch` with browser `User-Agent`, `Accept-Language: es-419,es;q=0.9`, configurable timeout (12s default), and injectable `fetchFn`.
   - `get-all.operation.ts`: Scrape `/film`, `/series`, `/genero/<slug>`, `/buscar?q=<query>`, and `?page=<n>` pagination; parse `a.cv` catalog cards and normalize links to canonical `/pelicula/<slug>` and `/serie/<slug>` routes.
   - `get-detail.operation.ts`: Extract metadata from HTML + JSON-LD (`VideoObject`, `Movie`/`TVSeries`) + TMDB-compatible images on `img.cinehdplus.stream`, store `imdbId` and `embedUrl` in `context` (leaving `movieUrl` undefined), and parse all series seasons from the SSR `stagioni` payload enriched with Season 1 episode titles/thumbnails from `ol.ce-lista`.
   - `playlatinsrc.resolver.ts`: Fetch `playlatinsrc.co/movie/<imdbId>?lang=latino` or `playlatinsrc.co/serial/<imdbId>`, extract the signed page `token`, `ALT_URL`/`ALT_TV_BASE`, and session cookie, call `POST https://playlatinsrc.co/api/embed-links`, filter/prioritize audio (`latino` → `castellano`/`español` → `subtitulado`), and extract healthy HLS streams via `DroploadExtractor` + `SupervideoExtractor` + `verifyHlsManifestHealth`.
   - `unlimplay.resolver.ts`: Fetch `https://unlimplay.com/f/embed/movie/<imdbId>` or `https://unlimplay.com/f/embed/tv/<imdbId>/<season>/<episode>`, parse the `__ulpRun` language-keyed JSON map (`latino` → `español`/`castellano` → `subtitulado`), select signed direct `cps.php?...&x=.m3u8` streams, and validate manifest health.
   - `get-url.operation.ts`: Orchestrate IMDb ID discovery (from `detailContext.imdbId` / `detailContext.embedUrl` fast path or detail HTML fallback), resolve up to 2 healthy streams (primary + `fallbackUrl`) from `playlatinsrc` first and `unlimplay` as secondary/fallback, and wrap outputs with `formatM3u8ProxyUrl` (`directSegments: false`).
3. **Wire `cinehdplus` cleanly into LissTV and prevent URL heuristic collisions:**
   - Create `builder/cinehdplus.build.ts` and register `"cinehdplus"` in `builder/factory.ts`, `drivers/registry.ts` (wrapped in `CachedDriverDecorator`), and `components/ui/ProviderSelector.tsx` fallback lists.
   - **Critical navigation collision fix (`utils/navigation.ts`):** Every CineHDPlus slug ends with `-online` (6 alphanumeric characters), which matches Megadede's legacy `/-[a-z0-9]{6}(?:#.*)?$/i` heuristic in `inferProviderFromLink`. Add explicit `cinehdplus` matching BEFORE the `megadede` block so `/pelicula/<id>-ver-...-online` and `/serie/<id>-ver-...-online` are never hijacked by Megadede. Also map raw `/film/<slug>` paths to `/pelicula/<slug>/player` in `getPlayerHref`.
4. **Full mocked unit test suite:**
   - Unit tests for `DroploadExtractor` & `SupervideoExtractor` in `tests/strategies/_shared/hoster-extractors.test.ts` (or dedicated test file under `tests/strategies/_shared/`).
   - Unit tests in `tests/strategies/cinehdplus/` (`client.test.ts`, `get-all.test.ts`, `get-detail.test.ts`, `playlatinsrc.test.ts`, `unlimplay.test.ts`, `get-url.test.ts`), `tests/drivers/cinehdplus-registry.test.ts`, and `inferProviderFromLink` / `getPlayerHref` collision tests. Zero live network calls.

### Non-Goals
- Adding `Pelis182` or `LACartoons` (separate follow-up project after `CineHDPlus` ships).
- Supporting `Mixdrop` (MP4 hoster; would require generalizing `app/api/video/route.ts` away from its hardcoded Mediafire `Referer`, unnecessary given 3 independent HLS sources already available).
- Supporting `Doodstream` (fails plain HTTP `fetch` due to anti-bot blocking).
- Extracting third-party hoster URLs listed inside `unlimplay.com` (`voe`, `streamwish`, `filemoon`, `netu`, `streamtape`) or `mf.php` (returns `400 {"ok":false,"error":"modo"}`) — `unlimplay.resolver.ts` consumes only UnLimPlay's signed direct `cps.php?...&x=.m3u8` streams.
- Changing `DEFAULT_PROVIDER` (`megadede` stays default).
- Persisting CineHDPlus manifests to MinIO (upstream HLS URLs carry expiring tokens and require hoster `Referer`; streams run through `/api/video/m3u8` with `directSegments: false`).

### Anti-Goals
- No Cloudflare bypasses, FlareSolverr calls, or Playwright browser launches.
- Zero provider-to-provider imports (`strategies/cinehdplus/` imports only from `@/types/movie` and `@/strategies/_shared/`).
- Do not break or alter `DEFAULT_HOSTER_EXTRACTORS` behavior for `megadede`, `pelismart`, or `cinecalidad`.
- No `any`, `@ts-ignore`, empty `catch` blocks, or live network calls in tests (per `AGENTS.md`).

---

## 3. Constraints (`AGENTS.md` & Existing Architecture)

- **Strict TypeScript:** `strict: true`, zero `any`; validate external JSON responses (`playlatinsrc.co` and `__ulpRun`) safely using type guards or narrow parsing helpers.
- **Unchanged Driver Contracts:** Do not alter `MovieDriver`, `StrategyGetAllMovies`, `StrategyGetMovieDetails`, or `StrategyGetUrl` in `types/driver.ts`.
- **`CachedDriverDecorator` Compatibility:**
  - Cap `tags` at `MAX_TAGS = 4` (`CachedDriverDecorator.getDetail()` invalidates entries with `tags.length > 10`).
  - Strip `"online gratis en español"` and year suffixes from `<h1>` and reject empty or `"cinehdplus"` titles.
  - Keep `movieUrl` undefined in `GetDetail` (store `imdbId` and `embedUrl` in `context`).
- **Vidstack HLS Detection:** Both `MobileAndDesk` and `SmartTv` players infer HLS MIME type via `src.includes("m3u8")`. Always format returned URLs via `formatM3u8ProxyUrl` (`/api/video/m3u8?url=...&referer=...`), which guarantees `"m3u8"` in the URL.
- **Error Classification Compatibility (`services/v1-catalog.service.ts`):** Throw `CineHdPlusError` with descriptive messages (e.g., `"Unable to locate IMDb ID or embed URL"`, `"Could not extract any playable HLS stream"`) aligned with `classifyStreamError` so `/api/v1/stream` maps unavailable streams cleanly to `422 STREAM_UNAVAILABLE`.
- **Test Runner:** `npm test` runs `node --import ./tests/register.mjs --test tests/**/*.test.ts tests/**/**/*.test.ts` (up to 2 directory levels under `tests/`). Lint (`npm run lint`) and type-check (`npx tsc --noEmit`) must pass.

---

## 4. Approaches Considered

1. **Add `CineHDPlus` and `Pelis182` as two separate projects, starting with `CineHDPlus` — Selected**
   - *Trade-offs:* Delivers the biggest immediate playback redundancy jump (3 independent HLS sources in one provider: `dropload`, `supervideo`, `unlimplay`), adds two reusable shared extractors in `strategies/_shared/extractors/`, and keeps each provider delivery focused and independently verifiable before moving to `Pelis182`.
2. **Start with `Pelis182` only — Rejected**
   - *Trade-offs:* Faster initial implementation (single direct HLS CDN `paulinito.com` → `spark.9bg.net`, no obfuscation), but adds only 1 CDN rather than a multi-hoster fallback layer. Scheduled as Project 2 instead.
3. **Bundle `CineHDPlus`, `Pelis182`, and `LACartoons` (`ok.ru`) together — Rejected**
   - *Trade-offs:* Oversized multi-provider PR with higher review/regression risk, and `LACartoons` serves a niche retro-cartoon catalog rather than the core movies/series pain point.

---

## 5. Architecture & File Structure

```text
strategies/
├── _shared/
│   └── extractors/
│       ├── dropload.extractor.ts     # DroploadExtractor + extractDroploadM3u8
│       ├── supervideo.extractor.ts   # SupervideoExtractor + extractSupervideoM3u8
│       └── index.ts                  # Export DroploadExtractor, SupervideoExtractor
└── cinehdplus/
    ├── types.ts                      # CineHdPlusDetailContext, PlayLatinSource, UnlimplayMap, etc.
    ├── client.ts                     # CINEHDPLUS_BASE_URL, CineHdPlusError, cineHdPlusFetch
    ├── playlatinsrc.resolver.ts      # Fetch token, POST /api/embed-links, sort languages & extract HLS
    ├── unlimplay.resolver.ts         # Fetch embed page, parse __ulpRun JSON, extract direct cps.php HLS
    ├── get-all.operation.ts          # parseCineHdPlusCatalog, GetAll
    ├── get-detail.operation.ts       # parseCineHdPlusDetail, GetDetail
    └── get-url.operation.ts          # GetUrl (PlayLatinSRC primary + UnLimPlay fallback/secondary)

builder/
├── cinehdplus.build.ts               # CineHdPlusMovieBuilder implementing MovieBuilder<MovieContext>
└── factory.ts                        # Register "cinehdplus" + createCineHdPlusContext()

drivers/
└── registry.ts                       # Register CachedDriverDecorator(MovieContextFactory.driver("cinehdplus"))

components/ui/
└── ProviderSelector.tsx              # Add { id: "cinehdplus", name: "CineHDPlus" } to fallback arrays

utils/
└── navigation.ts                     # Match cinehdplus URLs & /\d+-ver-.*-online/ BEFORE megadede heuristic; handle /film/ in getPlayerHref

tests/
├── strategies/
│   ├── _shared/
│   │   └── cinehdplus-extractors.test.ts  # DroploadExtractor & SupervideoExtractor unit tests
│   └── cinehdplus/
│       ├── client.test.ts
│       ├── get-all.test.ts
│       ├── get-detail.test.ts
│       ├── playlatinsrc.test.ts
│       ├── unlimplay.test.ts
│       └── get-url.test.ts
└── drivers/
    └── cinehdplus-registry.test.ts        # Registry wiring + navigation collision tests
```

---

## 6. Key Technical Specifications (Live-Verified)

### 6.1 Shared Extractors (`strategies/_shared/extractors/`)
- **`DroploadExtractor`** (`priority = 4`):
  - `canHandle(serverName, embedUrl)`: matches `dropload`, `dr0pstream`, or `dropcdn` (case-insensitive) in `serverName` or `embedUrl`.
  - `extract(embedUrl, options)`: `fetchFn(embedUrl)` with browser `User-Agent` and `Referer: options?.referer` (when provided), 10s timeout. Runs `unpackDeanEdwards(html)` → `extractM3u8FromUnpacked(unpacked)` (with direct `.m3u8` regex fallback on raw HTML). Rejects `isDeadCdn(url)` or `aviso.mp4`.
- **`SupervideoExtractor`** (`priority = 5`):
  - `canHandle(serverName, embedUrl)`: matches `supervideo`, `superplayer`, or `supercdn` (case-insensitive) in `serverName` or `embedUrl`.
  - `extract(embedUrl, options)`: same clean P.A.C.K.E.R. unpack + `.m3u8` extraction flow with `Referer: options?.referer` (when provided), 10s timeout, dead-CDN & `aviso.mp4` filtering.
- **Note on `DEFAULT_HOSTER_EXTRACTORS`:** Keep `DEFAULT_HOSTER_EXTRACTORS` unchanged (still the 4 existing extractors) so existing Embed69 tests and behavior stay untouched. `CineHdPlusGetUrl` / `playlatinsrc.resolver.ts` constructs its own default extractor list `[new DroploadExtractor(), new SupervideoExtractor()]`.

### 6.2 `GetAll` (`strategies/cinehdplus/get-all.operation.ts`)
- **Endpoint routing:**
  - `search` (non-empty): `/buscar?q=${encodeURIComponent(search.trim())}` (append `&page=${pageNumber}` when `pageNumber > 1`).
  - `slug` in `["series", "serie", "tv"]`: `/series${pageNumber > 1 ? `?page=${pageNumber}` : ""}`.
  - `slug` starting with `"genero/"` or `"generos/"`: normalize to `/genero/${slugPart}${pageNumber > 1 ? `?page=${pageNumber}` : ""}`.
  - `slug` in `["", "home", "movies", "movie", "peliculas", "pelicula", "film"]` (note: `Navbar.tsx` and `/api/v1/catalog?filter=peliculas` pass `"peliculas"`): `/film${pageNumber > 1 ? `?page=${pageNumber}` : ""}`.
  - Any other non-empty `slug`: `/${slug.replace(/^\/+/, "")}${pageNumber > 1 ? `?page=${pageNumber}` : ""}`.
- **Card DOM parsing (`a.cv` inside `.grid`, verified live):**
  - `href`: `/film/<slug>` → canonical `link: "/pelicula/<slug>"`, `type: "movie"`, `context: { provider: "cinehdplus", slug, upstreamPath: "/film/<slug>" }`.
  - `href`: `/serie/<slug>` → canonical `link: "/serie/<slug>"`, `type: "serie"`, `context: { provider: "cinehdplus", slug, upstreamPath: "/serie/<slug>" }`.
  - `title`: `.cv-t` text (fallback `a.cv[title]` or `img[alt]`).
  - `image`: `.cv-art img[src]` (or `data-src`), keeping full `https://img.cinehdplus.stream/t/p/w342/...` URL.
  - `year`: `.cv-m` 4-digit regex match.
  - `rating`: `.rate` numeric text with comma normalized to dot (`"5,3"` → `"5.3"`).
  - Deduplicate items by normalized `link`.
- **Pagination:** Inspect `.carica a[href]` (e.g., `<a href="/film?page=2">más títulos</a>`) and any `[?&]page=(\d+)` links. Set `hasMore = nextPage > currentPage` and `lastPageNumber = hasMore ? Math.max(maxFoundPage, currentPage + 1) : currentPage`.

### 6.3 `GetDetail` (`strategies/cinehdplus/get-detail.operation.ts`)
- **Upstream path resolution:**
  - `/pelicula/<slug>` → fetch `/film/<slug>` on `cinehdplus.stream`.
  - `/serie/<slug>` → fetch `/serie/<slug>` on `cinehdplus.stream`.
  - Strip any `#sN-eM` hash or query string before fetching.
- **Metadata extraction (verified live):**
  - Parse `<script type="application/ld+json">` blocks:
    - `VideoObject.embedUrl` → e.g. `https://playlatinsrc.co/movie/tt1877830` or `https://playlatinsrc.co/serial/tt0460681`. Extract `imdbId` via `/(tt\d{6,10})/i` (fallback: scan full HTML for `playlatinsrc.co/(?:movie|serial)/(tt\d{6,10})`).
    - `Movie` / `TVSeries`: primary source for clean `name` and `description` (`caption`).
  - HTML fallbacks:
    - `title`: `<h1>` text excluding `.chh-anno` and `.chh-h1sub` (or `meta[property="og:title"]` stripped of `"Ver "` prefix and `" Online Gratis en Español - CineHDPlus"` suffix). Reject empty or `"cinehdplus"`.
    - `image`: poster `<img src*="img.cinehdplus.stream/t/p/w500/">` (fallback `meta[property="og:image"]`).
    - `backgroundImage`: `<img src*="img.cinehdplus.stream/t/p/w1280/">` or `meta[property="og:image"]` upgraded to `/t/p/original/` (verified `200 OK` on `img.cinehdplus.stream`).
    - `year`: `.chh-anno` or `.chh-badge` 4-digit year.
    - `rating`: `.chh-voto` or `.b-imdb` numeric text (comma normalized to dot).
    - `tags`: `.chh-gen a.chh-gpill` texts, deduplicated and capped at `MAX_TAGS = 4`.
- **Series Seasons & Episodes (single-request SSR parsing, verified live):**
  - Parse `"stagioni":[...]` from the SSR script payload (unescaping `\"` / `\\` inside `__next_f` chunks) to extract every season `{ season_number, name, poster_path, disponibili, totali }` (filter `season_number > 0`).
  - Parse Season 1's rendered `<ol class="ce-lista"> li a` items for episode titles (`<b>1x01 · Piloto</b>` → strip `1x01 · ` prefix) and stills (`.ce-foto img[src]`).
  - Build `Season[]` for all seasons:
    - For each season `s`, generate episodes `1..count` (`count = disponibili || totali || parsedS1Count`), using parsed Season 1 titles/thumbnails when available and falling back to `"Episodio ${epNum}"` and season poster (`https://img.cinehdplus.stream/t/p/w500${poster_path}`) or show poster `image`.
    - Each episode carries:
      - `link: "/serie/${cleanSlug}#s${seasonNum}-e${epNum}"`
      - `context: { provider: "cinehdplus", slug: cleanSlug, imdbId, embedUrl, season: seasonNum, episode: epNum }`
  - If `stagioni` is absent on a series page, fall back to building Season 1 from `<ol class="ce-lista">` alone.
- **Top-level metadata:** `provider: "cinehdplus"`, `movieUrl: undefined`, `context: { provider: "cinehdplus", slug: cleanSlug, upstreamPath, imdbId, embedUrl, mediaType: isSeries ? "serie" : "movie" }`.

### 6.4 `PlayLatinSRC` Resolver (`strategies/cinehdplus/playlatinsrc.resolver.ts`)
- **Embed URL construction:**
  - Movie: `https://playlatinsrc.co/movie/${imdbId}?lang=latino` (verified live: `?lang=latino` only sets initial UI tab; `POST /api/embed-links` always returns all available languages).
  - Series episode: `https://playlatinsrc.co/serial/${imdbId}`
- **Step 1 (Token, Cookie & Alt Fallback URL):** `GET` the embed page with `Referer: https://cinehdplus.stream/`. Extract:
  - `token` from `/token\s*:\s*["']([^"']+)["']/`
  - Optional `Cookie` header from `Set-Cookie` (first key=value pair)
  - Optional fallback URL (unescaping JS `\/` → `/`):
    - Movie: `var ALT_URL = "https:\/\/unlimplay.com\/f\/embed\/movie\/tt0468569";` → full embed URL.
    - Series: `var ALT_TV_BASE = "https:\/\/unlimplay.com\/f\/embed\/tv\/tt0460681\/";` → already includes `imdbId`; construct `${altTvBase.replace(/\/+$/, "")}/${season}/${episode}`.
- **Step 2 (`POST /api/embed-links`) & Verified Wire Schema:**
  - Headers: `Content-Type: application/json`, `Referer: <embedPageUrl>`, `Origin: https://playlatinsrc.co`, plus `Cookie` if received.
  - Wire schema for each source (`PlayLatinSource`):
    ```typescript
    export interface PlayLatinSource {
      id?: string;
      name?: string;     // e.g. "dropload.io", "supervideo.tv", "doodstream.com", "mixdrop.ag"
      url: string;       // direct embed hoster URL, e.g. "https://dr0pstream.com/e/...", "https://superplayer.ws/e/..."
      version?: string;  // "latino" | "castellano" | "subtitulado" (often omitted on TV episodes -> treat as "latino")
      embed?: boolean;
      kind?: string;
      rank?: number;
    }
    ```
  - Body & response:
    - Movie: `{ type: "movie", id: imdbId, token }` → `{ ok: boolean; sources?: PlayLatinSource[] }`.
    - Series: `{ type: "tv", id: imdbId, token }` → `{ ok: boolean; tv?: { seasons?: Array<{ season_number: number; episodes?: Array<{ episode_number: number; sources?: PlayLatinSource[] }> }> } }`; locate the matching `(season, episode)` entry.
- **Step 3 (Language Tiering, Hoster Referer & Extraction):**
  - Normalize `version` to lowercase (`"español"` / `"esp"` → `"castellano"`, `"lat"` / omitted → `"latino"`, `"sub"` → `"subtitulado"`).
  - Group sources into ordered language tiers: requested `options.language` (if given) → `"latino"` → `"castellano"` → `"subtitulado"` → other.
  - Within each language tier, filter to sources handled by `[DroploadExtractor, SupervideoExtractor]` (matching `source.name ?? ""` and `source.url`), sorted by extractor `priority` then `rank` ascending.
  - For each candidate:
    - Run `extractor.extract(source.url, { referer: "https://playlatinsrc.co/", fetchFn })`.
    - Derive `hosterReferer = new URL(source.url).origin + "/"` (verified live: `source.url` is already the post-redirect hoster origin `https://dr0pstream.com/` or `https://superplayer.ws/`, and `dropcdn.io` / `supercdn.ws` return `200 OK` `#EXTM3U` with that origin as `Referer`).
    - Validate with `healthChecker(m3u8Url, hosterReferer, fetchFn)` (`verifyHlsManifestHealth`).
    - Collect up to 2 healthy streams `{ m3u8Url, hosterReferer }`.
  - **Language-tier boundary rule (matching `vidurl.resolver.ts`):** Stop after the **first language tier that yields ≥ 1 healthy stream** and return `{ streams, resolvedLanguage, altUrl }` so `fallbackUrl` never silently switches audio language.

### 6.5 `UnLimPlay` Fallback Resolver (`strategies/cinehdplus/unlimplay.resolver.ts`)
- **URL construction:**
  - Movie: `altUrl` (if extracted from `playlatinsrc.co`) or `https://unlimplay.com/f/embed/movie/${imdbId}`
  - Series episode: `${altTvBase}/${season}/${episode}` (if extracted) or `https://unlimplay.com/f/embed/tv/${imdbId}/${season}/${episode}`
- **Verified Wire Format (`__ulpRun` JSON map):**
  - Fetch with `Referer: https://playlatinsrc.co/`.
  - The page emits multiple `__ulpRun("<hash>", ["<json-string>"])` calls (e.g., player config `{ on, skip, ... }` and the sources map).
  - Iterate all `__ulpRun` matches, JSON-unescape the first array string element, and identify the language-keyed map (`UnlimplayMap = Record<string, Record<string, string>>`) where top-level keys match known language buckets (`latino`, `español`, `castellano`, `subtitulado`) and values are plain `Record<string, string>` objects (e.g. `{"latino":{"filelions":"https://unlimplay.com/cps.php?...&x=.m3u8","vidara":"https://unlimplay.com/cps.php?...&x=.m3u8","voe":"https://voe.sx/e/..."}}`).
  - Normalize outer language keys (`"español"` → `"castellano"`).
  - If `strictLanguage` is passed (when populating a secondary `fallbackUrl` for an already-resolved PlayLatinSRC stream), inspect ONLY that language bucket so audio language stays consistent; otherwise (full fallback when PlayLatinSRC returned 0 streams) try `requested` → `latino` → `castellano` → `subtitulado`.
  - Collect only values whose resolved URL (resolving relative `/cps.php?...` against `https://unlimplay.com`) has pathname `/cps.php` (strictly skipping `/mf.php` and non-`unlimplay.com` external hosters).
  - Validate via `healthChecker(cpsUrl, "https://unlimplay.com/", fetchFn)` (`verifyHlsManifestHealth`) and return `{ m3u8Url: cpsUrl, hosterReferer: "https://unlimplay.com/" }`.

### 6.6 `GetUrl` Orchestration (`strategies/cinehdplus/get-url.operation.ts`)
1. Determine `(season, episode)` from `options.season`/`options.episode`, `options.detailContext`, `options.params`, or `#s(\d+)-e(\d+)` in `path`.
2. Resolve `imdbId` (and optional `embedUrl`):
   - Fast path: `options?.detailContext?.imdbId` (or regex from `options?.detailContext?.embedUrl`).
   - Fallback: fetch the CineHDPlus detail page (`/film/<slug>` or `/serie/<slug>` derived from `path`) and extract `imdbId` from `VideoObject.embedUrl` / `playlatinsrc.co/(?:movie|serial)/(tt\d+)`.
3. Call `resolvePlayLatinStreams(...)` to collect up to 2 healthy streams within the highest-priority working language tier (`resolvedLanguage`).
4. If `streams.length === 0`, call `resolveUnlimplayStream(...)` across ordered language tiers as full fallback. If `streams.length === 1`, call `resolveUnlimplayStream(..., { strictLanguage: resolvedLanguage })` to populate an independent same-language `fallbackUrl`.
5. If 0 streams remain, throw `new CineHdPlusError("Could not extract any playable HLS stream from CineHDPlus")`.
6. Format `primary` and optional `secondary` via `formatM3u8ProxyUrl(stream.m3u8Url, stream.hosterReferer)` and return:
   `{ url: primaryProxyUrl, fallbackUrl: secondaryProxyUrl, directSegments: false, headers: { Referer: primary.hosterReferer } }`.

### 6.7 Navigation & Provider Registration
- **`utils/navigation.ts` (`inferProviderFromLink`):**
  - Add BEFORE the `megadede` block:
    ```typescript
    if (
      clean.includes("cinehdplus") ||
      /^\/?(?:pelicula|serie|film)\/\d+-ver-.+-online(?:$|[?#])/i.test(clean)
    ) {
      return "cinehdplus";
    }
    ```
  - In `getPlayerHref`: include `parts[0] === "film"` mapped to `/pelicula/${slug}/player${querySuffix}` alongside `pelicula | serie | anime`.
- **`builder/cinehdplus.build.ts`:** Instantiates `MovieContext` with `id: "cinehdplus"`, `name: "CineHDPlus"`, `GetAll`, `GetDetail`, `GetUrl` (injecting `verifyHlsManifestHealth`).
- **`builder/factory.ts`, `drivers/registry.ts`, `components/ui/ProviderSelector.tsx`:** Register `"cinehdplus"` as an enabled provider.
- **`services/v1-catalog.service.ts`:** Uses default `PROVIDER_CAPABILITIES` (`enabled: true, supportsMovies: true, supportsSeries: true`), so no capability override is needed unless genre filter normalization requires it.

---

## 7. Decisions Made vs. Left to the Builder

### Decided Here
- **Scope:** Project 1 = `CineHDPlus` only; `Pelis182` will be designed and implemented separately afterward.
- **Video sources:** 3 HLS-only independent sources (`DroploadExtractor`, `SupervideoExtractor`, `UnLimPlay` direct `cps.php`). `Mixdrop` (MP4) and `Doodstream` are explicitly out of scope.
- **Shared layer:** Add `DroploadExtractor` and `SupervideoExtractor` to `strategies/_shared/extractors/` without modifying `DEFAULT_HOSTER_EXTRACTORS`.
- **Series parsing:** Single-request SSR `stagioni` + `ol.ce-lista` enrichment in `GetDetail` (avoiding extra `playlatinsrc.co` network calls during detail load).
- **Collision protection:** Match CineHDPlus `-online` slug pattern before Megadede's 6-char suffix heuristic in `utils/navigation.ts`.
- **Resilience bonus (my call — confirm while reading):** Match `vidurl.resolver.ts` by stopping at the first language tier with ≥ 1 healthy stream so `fallbackUrl` never silently changes audio language; when `playlatinsrc.co` returns only 1 healthy stream, query `unlimplay.com` strictly in that same language tier to populate an independent backup `fallbackUrl`.
- **Route aliasing (my call — confirm while reading):** Map `"peliculas"`, `"pelicula"`, `"movie"`, `"movies"`, `"film"`, `"home"`, and `""` directly to `/film` in `GetAll` so `Navbar.tsx` (`/?filter=peliculas`) and `/api/v1/catalog?filter=peliculas` work without extra redirects.

### Left to the Builder
- Exact helper function names and internal decomposition inside `playlatinsrc.resolver.ts`, `unlimplay.resolver.ts`, and DOM parsers (following `AGENTS.md`: small single-responsibility functions, ≤ 3 params or options object, early returns).
- Exact timeout values per sub-request (keeping total `GetUrl` well within the platform's 60s budget — e.g., 8–10s per upstream fetch, 4s per manifest health check).
- Whether `tests/strategies/_shared/cinehdplus-extractors.test.ts` is a new file or appended to `tests/strategies/_shared/hoster-extractors.test.ts`.
- Exact genre slug normalization in `GetAll` if `v1-catalog.service.ts` passes any custom filter slugs.
