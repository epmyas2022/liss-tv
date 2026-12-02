# LaMovie Provider & Shared Vimeos Extractor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add LaMovie (`https://lamovie.org`) as an isolated JSON-API streaming provider in LissTV (movies, series, anime, novels, search) while promoting `VimeosExtractor` and HLS stream health validation into `strategies/_shared/extractors/` so both `cinecalidad` and `lamovie` share them cleanly.

**Architecture:** Extract `verifyHlsManifestHealth` and `formatM3u8ProxyUrl` into `strategies/_shared/extractors/health.ts` (re-exported by `embed69/`), add `VimeosExtractor` (`priority = 0`) into `strategies/_shared/extractors/` and adapt `strategies/cinecalidad/extractors/vimeos.extractor.ts` to delegate to it. Implement `strategies/lamovie/` (`types`, `client` with 24h in-memory WP genre map, pure `mappers`, `GetAll`, `GetDetail`, `GetUrl`) using collision-free `context` keys (`postId` for movies, `showPostId` for serialized shows, `episodePostId` + `showPostId` for episodes), then wire `builder`, `factory`, `registry`, `ProviderSelector`, and `utils/navigation.ts`.

**Tech Stack:** TypeScript (`strict: true`), Next.js App Router, Node native test runner (`npm test`), ESLint.

**Spec:** `docs/superpowers/specs/2026-12-02-lamovie-provider-design.md`

## Global Constraints

- Strict TypeScript (`strict: true`), zero `any`, zero `@ts-ignore`, zero empty `catch` blocks.
- Do not modify `MovieDriver`, `StrategyGetAllMovies`, `StrategyGetMovieDetails`, or `StrategyGetUrl` in `types/driver.ts`.
- Zero provider-to-provider imports (`strategies/lamovie/` never imports from `cinecalidad/`, `pelismart/`, or `megadede/`).
- Zero hardcoded provider domains inside `strategies/_shared/`.
- Do not change `DEFAULT_PROVIDER` (`"megadede"` stays default; `"lamovie"` coexists).
- Preserve all existing Cinecalidad, Megadede, Pelismart, and v1 API unit tests without regressions.
- All unit tests mock HTTP requests (zero live network calls) and live at most 2 levels under `tests/`.
- Atomic Conventional Commits with zero AI attribution or `Co-Authored-By`.

## Review Focus

1. **Empty search envelope (`{"error": true, "message": "empty"}`) and non-catalog post types (`"episodes"`, `"wwe"`) in `/search?postType=any`:** `GetAll` must return `{ movies: [], lastPageNumber: 1, hasMore: false }` (not `undefined`, which `/api/v1/catalog` turns into `502`) and filter out non-catalog types (pinned in Task 2 and Task 3).
2. **Shows starting at a season other than `1` (e.g., Season `0` or Season `2`) and seasons with `> 100` episodes (`pagination.last_page > 1`):** `GetDetail` must read `data.seasons` even when `season=1` returns `posts: []`, fetch every remaining season in bounded parallel batches, and paginate multi-page seasons (pinned in Task 4).
3. **Show vs. Episode `postId` collision on `PlayerView` reload or `movie.store.ts` spread:** Serialized show `MediaDetail.context` carries `showPostId` (never `postId`), episodes carry `episodePostId` + `showPostId`, and `GetUrl` verifies episode coordinates match before trusting `episodePostId` (pinned in Task 2, Task 4, and Task 5).
4. **Unhealthy/502 CDN manifests and `downloads[]` noise on `/player?postId=`:** `GetUrl` must ignore `downloads[]`, skip embeds whose HLS manifest fails `verifyHlsManifestHealth` (or returns `videoapp.zip` with no extractor), and fall back to the next valid hoster/language or throw `LaMovieError` with a `classifyStreamError`-compatible message (`422 STREAM_UNAVAILABLE`) (pinned in Task 5).
5. **Cookie-selected LaMovie episode links (`/serie/friends-1994#s1-e1`) vs Megadede's legacy `#sN-eM` heuristic:** `inferProviderFromLink` must recognize `lamovie` URLs and `v1-catalog.service.ts` must resolve cookie-selected `lamovie` requests to `"lamovie"` without breaking legacy Megadede links (pinned in Task 6).

---

### Task 1: Shared `health.ts`, `VimeosExtractor`, and Cinecalidad Thin Adapter

**Files:**
- Create: `strategies/_shared/extractors/health.ts`
- Create: `strategies/_shared/extractors/vimeos.extractor.ts`
- Modify: `strategies/_shared/extractors/index.ts`
- Modify: `strategies/_shared/embed69/types.ts`
- Modify: `strategies/_shared/embed69/vidurl.resolver.ts`
- Modify: `strategies/cinecalidad/extractors/vimeos.extractor.ts`
- Test: `tests/strategies/_shared/hoster-extractors.test.ts` (and run existing `tests/strategies/cinecalidad/*.test.ts`, `tests/strategies/_shared/vidurl.resolver.test.ts`)

**Interfaces:**
- Consumes: `strategies/_shared/extractors/dean-edwards.ts` (`unpackDeanEdwards`, `extractM3u8FromUnpacked`, `isDeadCdn`), `strategies/_shared/extractors/types.ts` (`HosterExtractor`, `HosterExtractOptions`).
- Produces:
  - `strategies/_shared/extractors/health.ts`: `StreamHealthChecker`, `verifyHlsManifestHealth(m3u8Url: string, referer: string, fetchFn?: typeof fetch): Promise<boolean>`, `formatM3u8ProxyUrl(rawUrl: string, hosterReferer: string): string`
  - `strategies/_shared/extractors/vimeos.extractor.ts`: `VimeosExtractor` (`name = "vimeos"`, `priority = 0`), `extractVimeosM3u8(embedUrl: string, options?: HosterExtractOptions): Promise<string | null>`
  - `strategies/_shared/extractors/index.ts`: exports `VimeosExtractor`, `extractVimeosM3u8`, `verifyHlsManifestHealth`, `formatM3u8ProxyUrl`, `StreamHealthChecker`, and includes `new VimeosExtractor()` at index 0 of `DEFAULT_HOSTER_EXTRACTORS` (length 4).
  - `strategies/cinecalidad/extractors/vimeos.extractor.ts`: backwards-compatible `unpackVimeosPacker` and `extractVimeosM3u8(embedUrl, fetchFn?)` delegating to `_shared`.

- [ ] **Step 1: Update `tests/strategies/_shared/hoster-extractors.test.ts` with failing `VimeosExtractor` tests**

Add assertions:
- `getHosterPriority("vimeos") === 0`, `findHosterExtractor("LaMovie", "https://vimeos.net/embed-abc.html")?.name === "vimeos"`, `DEFAULT_HOSTER_EXTRACTORS.length === 4`.
- `VimeosExtractor.extract` injects caller `referer` (`https://lamovie.org/`), unpacks Dean Edwards packed script, and extracts `https://p7.vimeos.zip/hls2/.../master.m3u8`.

- [ ] **Step 2: Run tests to verify RED**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/hoster-extractors.test.ts`
Expected: FAIL (`VimeosExtractor` not exported / length mismatch).

- [ ] **Step 3: Implement `health.ts`, `vimeos.extractor.ts`, update `index.ts`, re-export from `embed69/`, and adapt `strategies/cinecalidad/extractors/vimeos.extractor.ts`**

- Move `StreamHealthChecker`, `verifyHlsManifestHealth`, `formatM3u8ProxyUrl` to `strategies/_shared/extractors/health.ts` and re-export them from `strategies/_shared/embed69/types.ts` and `strategies/_shared/embed69/vidurl.resolver.ts`.
- Implement `VimeosExtractor` (`priority = 0`, `canHandle` matching `vimeos`, iterates all packed scripts via `unpackDeanEdwards` + `extractM3u8FromUnpacked`, fallback raw HTML, `AbortSignal.timeout(8_000)`, optional `Referer`).
- Replace `strategies/cinecalidad/extractors/vimeos.extractor.ts` with a ~15-line adapter delegating to `_shared` with `referer: "${CINECALIDAD_BASE_URL}/"`.

- [ ] **Step 4: Run shared + Cinecalidad tests to verify GREEN**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/*.test.ts tests/strategies/cinecalidad/*.test.ts`
Expected: PASS (all shared and Cinecalidad tests green).

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared strategies/cinecalidad/extractors/vimeos.extractor.ts tests/strategies/_shared/hoster-extractors.test.ts
git commit -m "feat(extractors): promote VimeosExtractor and HLS health utilities to shared layer"
```

---

### Task 2: LaMovie Types, API Client, Genre Cache & Pure Mappers

**Files:**
- Create: `strategies/lamovie/types.ts`
- Create: `strategies/lamovie/client.ts`
- Create: `strategies/lamovie/mappers.ts`
- Test: `tests/strategies/lamovie/client.test.ts`
- Test: `tests/strategies/lamovie/mappers.test.ts`

**Interfaces:**
- Consumes: `@/types/movie` (`Episode`, `MediaItem`, `Season`, `StoredMovie`).
- Produces:
  - `strategies/lamovie/types.ts`: `LaMoviePostType`, `LaMovieImages`, `LaMoviePost`, `LaMoviePagination`, `LaMovieListingResponse`, `LaMovieSingleResponse`, `LaMovieEpisode`, `LaMovieEpisodesListResponse`, `LaMovieEmbed`, `LaMoviePlayerResponse`, `LaMovieWpGenre`, `LaMovieDetailContext`.
  - `strategies/lamovie/client.ts`: `LAMOVIE_BASE_URL`, `LAMOVIE_API_BASE_URL`, `LAMOVIE_UPLOADS_BASE_URL`, `LAMOVIE_GENRES_ENDPOINT`, `LaMovieError` (`readonly status?: number`), `lamovieFetchJson<T>(urlOrApiPath: string, options?: RequestInit, fetchFn?: typeof fetch): Promise<T>`, `getGenreMap(fetchFn?: typeof fetch): Promise<Map<number, string>>`, `resetGenreCache(): void`.
  - `strategies/lamovie/mappers.ts`: `CATALOG_POST_TYPES`, `isCatalogPostType(type: string): type is LaMoviePostType`, `resolveLaMovieImage(raw?: string | null): string`, `mapPostToMediaItem(post: LaMoviePost): MediaItem | undefined`, `mapEpisodeToDomain(ep: LaMovieEpisode, show: { id: number; slug: string; postType: LaMoviePostType; poster: string }): Episode`, `mapPostToMediaDetail(post: LaMoviePost, genreMap: Map<number, string>, seasons?: Season[]): Omit<StoredMovie, "link" | "updatedAt"> | undefined`.

- [ ] **Step 1: Write failing tests in `tests/strategies/lamovie/client.test.ts` and `tests/strategies/lamovie/mappers.test.ts`**

`client.test.ts`:
- `lamovieFetchJson` resolves relative paths against `LAMOVIE_API_BASE_URL`, sends `Referer: https://lamovie.org/` and `Accept: application/json`, and throws `LaMovieError` with `status` on HTTP error or invalid JSON.
- `getGenreMap` decodes `&amp;` / `&#038;`, caches results across calls until `resetGenreCache()`, and returns an empty `Map` without throwing on upstream failure.

`mappers.test.ts`:
- `mapPostToMediaItem` maps `movies` -> `/pelicula/<slug>` with `context.postId`, maps `tvshows`/`animes`/`novels` -> `/serie/<slug>` with `context.showPostId` (and NO `postId`!), strips trailing `(YYYY)` from title, resolves `/thumbs/...` against `LAMOVIE_UPLOADS_BASE_URL`, and returns `undefined` for non-catalog types (`"episodes"`, `"wwe"`).
- `mapPostToMediaDetail` resolves `tags` from `genreMap` capped at `MAX_TAGS = 4`, formats `runtime: "106.0"` -> `"106 min"`, rejects `"LaMovie"` brand title, leaves `movieUrl` undefined, and omits `postId` on serialized shows.
- `mapEpisodeToDomain` builds `/serie/<slug>#s1-e1`, TMDB `still_path` (`https://image.tmdb.org/t/p/w500/...`) with show poster fallback, and stamps `{ provider: "lamovie", episodePostId, showPostId, slug, postType, season, episode }`.

- [ ] **Step 2: Run tests to verify RED**

Run: `node --import ./tests/register.mjs --test tests/strategies/lamovie/client.test.ts tests/strategies/lamovie/mappers.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `strategies/lamovie/types.ts`, `client.ts`, and `mappers.ts`**

Follow Sections 6.2, 6.2a, and 6.3 of the spec verbatim.

- [ ] **Step 4: Run tests to verify GREEN**

Run: `node --import ./tests/register.mjs --test tests/strategies/lamovie/client.test.ts tests/strategies/lamovie/mappers.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add strategies/lamovie/types.ts strategies/lamovie/client.ts strategies/lamovie/mappers.ts tests/strategies/lamovie/client.test.ts tests/strategies/lamovie/mappers.test.ts
git commit -m "feat(lamovie): add API client, genre cache, and pure domain mappers"
```

---

### Task 3: LaMovie `GetAll` Strategy

**Files:**
- Create: `strategies/lamovie/get-all.operation.ts`
- Test: `tests/strategies/lamovie/get-all.test.ts`

**Interfaces:**
- Consumes: `strategies/lamovie/client.ts` (`lamovieFetchJson`), `strategies/lamovie/mappers.ts` (`mapPostToMediaItem`), `strategies/lamovie/types.ts` (`LaMovieListingResponse`), `@/types/movie` (`Movies`, `StrategyGetAllMovies`).
- Produces: `GetAll` (constructor `(fetchFn?: typeof fetch)`) implementing `StrategyGetAllMovies`.

- [ ] **Step 1: Write failing test in `tests/strategies/lamovie/get-all.test.ts`**

Cover:
- Routing for default/movies, `series`/`tvshows`, `animes`, `novelas`/`novels`, and `search` (`postType=any&postsPerPage=24`).
- `{"error": true, "message": "empty"}` returns `{ movies: [], lastPageNumber: 1, hasMore: false }`.
- Non-catalog items (`type: "episodes"`) in `/search` are filtered out; duplicate slugs are deduplicated; `lastPageNumber` and `hasMore` reflect `data.pagination`.
- Upstream HTTP `503` returns `undefined`.

- [ ] **Step 2: Run test to verify RED**

Run: `node --import ./tests/register.mjs --test tests/strategies/lamovie/get-all.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `strategies/lamovie/get-all.operation.ts`**

Follow Section 6.4 of the spec.

- [ ] **Step 4: Run test to verify GREEN**

Run: `node --import ./tests/register.mjs --test tests/strategies/lamovie/get-all.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/lamovie/get-all.operation.ts tests/strategies/lamovie/get-all.test.ts
git commit -m "feat(lamovie): add GetAll catalog and search strategy"
```

---

### Task 4: LaMovie `GetDetail` Strategy

**Files:**
- Create: `strategies/lamovie/get-detail.operation.ts`
- Test: `tests/strategies/lamovie/get-detail.test.ts`

**Interfaces:**
- Consumes: `strategies/lamovie/client.ts` (`lamovieFetchJson`, `getGenreMap`), `strategies/lamovie/mappers.ts` (`mapPostToMediaDetail`, `mapEpisodeToDomain`), `strategies/lamovie/types.ts`, `@/types/movie` (`Season`, `StoredMovie`, `StrategyGetMovieDetails`).
- Produces: `GetDetail` (constructor `(fetchFn?: typeof fetch)`) implementing `StrategyGetMovieDetails`.

- [ ] **Step 1: Write failing test in `tests/strategies/lamovie/get-detail.test.ts`**

Cover:
- Movie detail (`/pelicula/la-caida-de-la-ballena-2026?provider=lamovie`): strips query/hash, resolves genre names (`MAX_TAGS = 4`), stamps `context.postId` and `movieUrl: undefined`.
- Serialized show fallback: `/serie/<slug>` tries `tvshows` (returns `{error:true, message:"404"}`) -> succeeds on `animes` -> fetches all seasons (including when season `1` has `posts: []` and `seasons: ["2"]`, plus multi-page season `last_page: 2`), sorts seasons and episodes ascending, stamps `showPostId` (no `postId`) on show `context` and `episodePostId` + `showPostId` on each episode `context`.
- Returns `undefined` when all candidate `postType` endpoints return `404`/error.

- [ ] **Step 2: Run test to verify RED**

Run: `node --import ./tests/register.mjs --test tests/strategies/lamovie/get-detail.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `strategies/lamovie/get-detail.operation.ts`**

Follow Section 6.5 of the spec (bounded batch concurrency `4` for remaining seasons, multi-page season pagination when `last_page > 1`, defensive link normalization stripping `[?#].*$`).

- [ ] **Step 4: Run test to verify GREEN**

Run: `node --import ./tests/register.mjs --test tests/strategies/lamovie/get-detail.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/lamovie/get-detail.operation.ts tests/strategies/lamovie/get-detail.test.ts
git commit -m "feat(lamovie): add GetDetail strategy with multi-season episode loading"
```

---

### Task 5: LaMovie `GetUrl` Strategy

**Files:**
- Create: `strategies/lamovie/get-url.operation.ts`
- Test: `tests/strategies/lamovie/get-url.test.ts`

**Interfaces:**
- Consumes: `strategies/lamovie/client.ts` (`LAMOVIE_BASE_URL`, `LaMovieError`, `lamovieFetchJson`), `strategies/lamovie/types.ts`, `strategies/_shared/extractors/index.ts` (`DEFAULT_HOSTER_EXTRACTORS`, `findHosterExtractor`, `getHosterPriority`, `formatM3u8ProxyUrl`, `verifyHlsManifestHealth`, `HosterExtractor`, `StreamHealthChecker`), `@/types/movie` (`GetUrlOptions`, `StrategyGetUrl`, `Url`).
- Produces: `LaMovieGetUrlDeps`, `GetUrl` (constructor `(deps?: LaMovieGetUrlDeps)`) implementing `StrategyGetUrl`.

- [ ] **Step 1: Write failing test in `tests/strategies/lamovie/get-url.test.ts`**

Cover:
- Movie fast path: uses `detailContext.postId` to call `/player?postId=104073&demo=0` directly without calling `/single/movies`, ignores `downloads[]` and unsupported `videoapp.zip`, extracts `vimeos.net` stream, verifies `#EXTM3U` health, returns proxied `/api/video/m3u8?url=...&referer=https%3A%2F%2Fvimeos.net%2F` with `directSegments: false`.
- Episode fast path: uses `detailContext.episodePostId` when coordinates match requested `season`/`episode`.
- Episode refresh safety (Review Focus #3): when `detailContext` has `{ showPostId: 104438, postType: "tvshows" }` (no `episodePostId`) and `path = "/serie/friends-1994/player?provider=lamovie#s1-e2"`, skips `/single/tvshows`, calls `/single/episodes/list?_id=104438&season=1` to resolve episode 2's `_id`, and calls `/player?postId={ep2Id}` (NEVER `/player?postId=104438`).
- Full fallback without context: resolves movie or episode `_id` via `/single/...` + `/single/episodes/list`.
- Unhealthy `502` manifest on first embed skips to healthy second embed/language; if all fail, throws `LaMovieError` containing `"Could not extract any playable HLS stream"`; if `postId` cannot be resolved, throws `LaMovieError` with `status: 404`.

- [ ] **Step 2: Run test to verify RED**

Run: `node --import ./tests/register.mjs --test tests/strategies/lamovie/get-url.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `strategies/lamovie/get-url.operation.ts`**

Follow Section 6.6 of the spec.

- [ ] **Step 4: Run test to verify GREEN**

Run: `node --import ./tests/register.mjs --test tests/strategies/lamovie/get-url.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/lamovie/get-url.operation.ts tests/strategies/lamovie/get-url.test.ts
git commit -m "feat(lamovie): add GetUrl strategy with Vimeos priority and HLS health validation"
```

---

### Task 6: Builder, Factory, Registry, `ProviderSelector`, Navigation & Full Verification

**Files:**
- Create: `builder/lamovie.build.ts`
- Modify: `builder/factory.ts`
- Modify: `drivers/registry.ts`
- Modify: `components/ui/ProviderSelector.tsx`
- Modify: `utils/navigation.ts`
- Test: `tests/drivers/lamovie-registry.test.ts`

**Interfaces:**
- Consumes: `strategies/lamovie/{get-all,get-detail,get-url}.operation.ts`, `strategies/context.ts`, `@/types/movie`.
- Produces: `LaMovieBuilder`, `MovieContextFactory.createLaMovieContext()`, `MovieContextFactory.driver("lamovie")`, `DriverRegistry` `"lamovie"` driver wrapped in `CachedDriverDecorator`, `ProviderSelector` fallback option, `inferProviderFromLink` `"lamovie"` matching.

- [ ] **Step 1: Write failing test in `tests/drivers/lamovie-registry.test.ts`**

Cover:
- `MovieContextFactory.driver("lamovie")` and `DriverRegistry.getDriver("lamovie")` return `id: "lamovie"`, `name: "LaMovie"`.
- `inferProviderFromLink` recognizes `https://lamovie.org/...` and `{ provider: "lamovie" }` without breaking legacy Megadede links.
- `v1-catalog.service.ts` `getDetailPayload` & `getStreamPayload` with `cookieProvider: "lamovie"` resolve `/serie/friends-1994#s1-e1` to `"lamovie"` (never hijacked by Megadede's `#sN-eM` regex).

- [ ] **Step 2: Run test to verify RED**

Run: `node --import ./tests/register.mjs --test tests/drivers/lamovie-registry.test.ts`
Expected: FAIL (`No builder found for provider: lamovie`).

- [ ] **Step 3: Wire `builder/lamovie.build.ts`, `builder/factory.ts`, `drivers/registry.ts`, `components/ui/ProviderSelector.tsx`, and `utils/navigation.ts`**

- [ ] **Step 4: Run targeted tests, full `npm test`, `npx tsc --noEmit`, and targeted `npx eslint`**

Run:
1. `node --import ./tests/register.mjs --test tests/drivers/lamovie-registry.test.ts tests/api/v1-routes.test.ts tests/continue-watching-navigation.test.ts`
2. `npm test`
3. `npx tsc --noEmit`
4. `npx eslint strategies/_shared strategies/cinecalidad/extractors/vimeos.extractor.ts strategies/lamovie builder/lamovie.build.ts builder/factory.ts drivers/registry.ts utils/navigation.ts tests/strategies/_shared tests/strategies/lamovie tests/drivers/lamovie-registry.test.ts`

Expected: ALL tests pass (`0` failures), `tsc` exits `0`, targeted `eslint` exits `0`.

- [ ] **Step 5: Commit**

```bash
git add builder/lamovie.build.ts builder/factory.ts drivers/registry.ts components/ui/ProviderSelector.tsx utils/navigation.ts tests/drivers/lamovie-registry.test.ts
git commit -m "feat(lamovie): wire provider registration and navigation inference"
```
