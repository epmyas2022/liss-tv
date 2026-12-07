# Pelis182 Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `Pelis182` (`https://pelis182.net`) as an enabled Spanish-Latino movies and series provider resolving direct multi-bitrate HLS streams from `paulinito.com` → `spark.9bg.net`.

**Architecture:** An isolated `strategies/pelis182/` package implements `types`, `client`, `get-all`, `get-detail`, `paulinito.resolver`, and `get-url`, reusing only shared `verifyHlsManifestHealth`, `formatM3u8ProxyUrl`, and `isDeadCdn` from `strategies/_shared/extractors/index.ts`. The provider is wired into `builder/`, `drivers/registry.ts`, `components/ui/ProviderSelector.tsx`, and `utils/navigation.ts`.

**Tech Stack:** Next.js App Router, TypeScript (`strict: true`), Cheerio, native Node `fetch`, Node native test runner (`node --import ./tests/register.mjs --test`), ESLint.

**Spec:** `docs/superpowers/specs/2026-12-07-pelis182-provider-design.md`

## Global Constraints

- Strict TypeScript (`strict: true`), zero `any`, zero `@ts-ignore`, zero empty `catch` blocks (`AGENTS.md`).
- Implement `StrategyGetAllMovies.operation(search?, slug?, pageNumber?)`, `StrategyGetMovieDetails.operation(link)`, and `StrategyGetUrl.operation(path, options?)` from `types/driver.ts` verbatim.
- `MediaItem.year` and `MediaItem.rating` are non-optional `string` (default `""`); `Season.season` is `string`; `Episode` requires `link`, `title`, `image`, `numberEpisode`, `caption`.
- Zero provider-to-provider imports (`strategies/pelis182/` depends only on `@/types/movie` and `@/strategies/_shared/extractors/index`).
- Cap detail `tags` at `MAX_TAGS = 4`, reject empty or `"pelis182"` titles, leave `movieUrl: undefined` in `GetDetail`.
- Format playable URLs via `formatM3u8ProxyUrl` (`directSegments: false`) and throw `Pelis182Error` messages aligned with `classifyStreamError`.
- Zero live network calls in tests; Conventional Commits with no AI attribution.

## Review Focus

- Out-of-range paginated search (`/?s=batman` page 2) returns HTTP 404 on Pelis182 → `GetAll.operation` returns `{ movies: [], hasMore: false, lastPageNumber: page - 1 }` cleanly instead of `undefined` (pinned in Task 2).
- Series pages mark unreleased episodes with `data-pending="true"` and HTML-escape `<iframe src="...">` inside `data-iframe` → `parsePelis182PlayerTargets` skips pending buttons and decodes `data-iframe` cleanly (pinned in Task 3).
- `GetUrl` receives `detailContext.playerUrl` from episode 1 while requesting `#s1-e3` (or `options.episode = 3`) → `GetUrl` must NOT reuse episode 1's `playerUrl`; it must refetch the page and match episode 3 (pinned in Task 5).
- `paulinito.com` may return JS-escaped slashes (`https:\/\/spark.9bg.net\/...`), dead CDNs, `aviso.mp4`, or duplicate mirror URLs → `extractPaulinitoM3u8` unescapes and rejects dead/takedown URLs, and `GetUrl` deduplicates resolved `.m3u8` streams (pinned in Tasks 4 & 5).
- Pelis182 slugs may end in a 6-char word (e.g. `/pelicula/the-batman`) or append `#s1-e1`, colliding with Megadede's legacy regex → `inferProviderFromLink` matches `pelis182` URLs before Megadede, and v1 cookie-selected Pelis182 requests stay routed to `"pelis182"` (pinned in Task 6).

---

### Task 1: Pelis182 Types and HTTP Client

**Files:**
- Create: `strategies/pelis182/types.ts`
- Create: `strategies/pelis182/client.ts`
- Test: `tests/strategies/pelis182/client.test.ts`

**Interfaces:**
- Consumes: standard TypeScript / Node `fetch`.
- Produces:
  - `types.ts`: `Pelis182DetailContext`, `Pelis182EpisodeTarget`, `Pelis182PlayerTargets`, `ResolvedPelis182Stream`.
  - `client.ts`: `PELIS182_BASE_URL = "https://pelis182.net"`, `PELIS182_USER_AGENT`, `Pelis182Error` (`statusCode?`, `url?`), `Pelis182FetchOptions`, `pelis182Fetch(pathOrUrl, options?)`.

- [ ] **Step 1: Write failing tests in `tests/strategies/pelis182/client.test.ts`**
- [ ] **Step 2: Run test to verify FAIL** (`node --import ./tests/register.mjs --test tests/strategies/pelis182/client.test.ts`)
- [ ] **Step 3: Implement `strategies/pelis182/types.ts` and `strategies/pelis182/client.ts`**
- [ ] **Step 4: Run test to verify PASS**
- [ ] **Step 5: Commit** (`feat(pelis182): add provider types and HTTP client`)

---

### Task 2: Pelis182 `GetAll` Operation (Catalog, Series, Genres, Search & Pagination)

**Files:**
- Create: `strategies/pelis182/get-all.operation.ts`
- Test: `tests/strategies/pelis182/get-all.test.ts`

**Interfaces:**
- Consumes: `StrategyGetAllMovies`, `Movies`, `MediaItem` from `@/types/movie`; `PELIS182_BASE_URL`, `Pelis182Error`, `pelis182Fetch` from `./client`.
- Produces:
  - `resolvePelis182ListPath(query?: { slug?: string; search?: string; page?: number }): { path: string; isSeriesRoute: boolean }`
  - `parsePelis182Catalog(html: string, currentPage?: number, isSeriesRoute?: boolean): Movies`
  - `GetAll implements StrategyGetAllMovies` (`operation(search?, slug?, pageNumber?)`)

- [ ] **Step 1: Write failing tests in `tests/strategies/pelis182/get-all.test.ts`** (covering route mapping, `article.p182-card` movie/series classification, `data-src` fallback on `data:` placeholder `src`, deduplication, `nav.pagination`, and Review Focus #1 HTTP 404 on paginated search page > 1)
- [ ] **Step 2: Run test to verify FAIL**
- [ ] **Step 3: Implement `strategies/pelis182/get-all.operation.ts`**
- [ ] **Step 4: Run test to verify PASS**
- [ ] **Step 5: Commit** (`feat(pelis182): implement GetAll catalog, series, genre, and search operation`)

---

### Task 3: Pelis182 `GetDetail` Operation (Metadata, JSON-LD & Episode Buttons)

**Files:**
- Create: `strategies/pelis182/get-detail.operation.ts`
- Test: `tests/strategies/pelis182/get-detail.test.ts`

**Interfaces:**
- Consumes: `StrategyGetMovieDetails`, `StoredMovie`, `Season`, `Episode` from `@/types/movie`; `PELIS182_BASE_URL`, `pelis182Fetch` from `./client`; `Pelis182EpisodeTarget`, `Pelis182PlayerTargets` from `./types`.
- Produces:
  - `toPelis182UpstreamPath(link: string): { upstreamPath: string; slug: string; hintIsSeries: boolean }`
  - `parsePelis182PlayerTargets(html: string, slug: string): Pelis182PlayerTargets`
  - `parsePelis182Detail(html: string, link: string): Omit<StoredMovie, "link" | "updatedAt"> | undefined`
  - `GetDetail implements StrategyGetMovieDetails` (`operation(link)`)

- [ ] **Step 1: Write failing tests in `tests/strategies/pelis182/get-detail.test.ts`** (covering movie detail with JSON-LD `@graph`, `MAX_TAGS = 4`, `movieUrl === undefined`, TMDB `/t/p/original/` backdrop, empty/site-name title rejection, series detail with `.episode-row button.server-button[data-iframe]` `T1X1`/`T1X2`, skipping `data-pending="true"` per Review Focus #2, and multiple movie server buttons)
- [ ] **Step 2: Run test to verify FAIL**
- [ ] **Step 3: Implement `strategies/pelis182/get-detail.operation.ts`**
- [ ] **Step 4: Run test to verify PASS**
- [ ] **Step 5: Commit** (`feat(pelis182): implement GetDetail metadata and episode parser`)

---

### Task 4: `Paulinito` Direct HLS Resolver

**Files:**
- Create: `strategies/pelis182/paulinito.resolver.ts`
- Test: `tests/strategies/pelis182/paulinito.test.ts`

**Interfaces:**
- Consumes: `isDeadCdn`, `verifyHlsManifestHealth`, `StreamHealthChecker` from `@/strategies/_shared/extractors/index`; `PELIS182_BASE_URL`, `PELIS182_USER_AGENT` from `./client`; `ResolvedPelis182Stream` from `./types`.
- Produces:
  - `extractPaulinitoM3u8(html: string): string | null`
  - `resolvePaulinitoStream(playerUrl: string, options?: { healthChecker?: StreamHealthChecker; fetchFn?: typeof fetch }): Promise<ResolvedPelis182Stream | null>`

- [ ] **Step 1: Write failing tests in `tests/strategies/pelis182/paulinito.test.ts`** (covering JWPlayer `sources: [{"file":"https://spark.9bg.net/.../video.m3u8"}]`, escaped `\/` slashes, fallback raw `.m3u8`, `Referer: https://pelis182.net/` forwarding, health check with `https://paulinito.com/` referer, dead-CDN / `aviso.mp4` / HTTP error / network error rejection per Review Focus #4)
- [ ] **Step 2: Run test to verify FAIL**
- [ ] **Step 3: Implement `strategies/pelis182/paulinito.resolver.ts`**
- [ ] **Step 4: Run test to verify PASS**
- [ ] **Step 5: Commit** (`feat(pelis182): implement Paulinito direct HLS resolver`)

---

### Task 5: Pelis182 `GetUrl` Operation

**Files:**
- Create: `strategies/pelis182/get-url.operation.ts`
- Test: `tests/strategies/pelis182/get-url.test.ts`

**Interfaces:**
- Consumes: `StrategyGetUrl`, `GetUrlOptions`, `Url` from `@/types/movie`; `formatM3u8ProxyUrl`, `verifyHlsManifestHealth`, `StreamHealthChecker` from `@/strategies/_shared/extractors/index`; `Pelis182Error`, `pelis182Fetch` from `./client`; `toPelis182UpstreamPath`, `parsePelis182PlayerTargets` from `./get-detail.operation`; `resolvePaulinitoStream` from `./paulinito.resolver`.
- Produces:
  - `Pelis182GetUrlDeps`, `GetUrl implements StrategyGetUrl` (`operation(path, options?)`)

- [ ] **Step 1: Write failing tests in `tests/strategies/pelis182/get-url.test.ts`** (covering movie fast path via `detailContext.playerUrl`, multi-server `fallbackUrl` + duplicate `.m3u8` deduplication per Review Focus #4, stale `detailContext.playerUrl` mismatch forcing refetch for requested `#s1-e3` per Review Focus #3, full detail fallback for movie & series episode, and typed `Pelis182Error` when missing player URL or 0 healthy streams)
- [ ] **Step 2: Run test to verify FAIL**
- [ ] **Step 3: Implement `strategies/pelis182/get-url.operation.ts`**
- [ ] **Step 4: Run test to verify PASS**
- [ ] **Step 5: Commit** (`feat(pelis182): implement GetUrl stream resolution operation`)

---

### Task 6: Builder, Factory, Registry, ProviderSelector & Navigation Wiring

**Files:**
- Create: `builder/pelis182.build.ts`
- Modify: `builder/factory.ts`
- Modify: `drivers/registry.ts`
- Modify: `components/ui/ProviderSelector.tsx`
- Modify: `utils/navigation.ts`
- Test: `tests/drivers/pelis182-registry.test.ts`

**Interfaces:**
- Consumes: `MovieContext` from `@/strategies/context`; `MovieBuilder` from `@/types/movie`; `GetAll`, `GetDetail`, `GetUrl` from `@/strategies/pelis182/*`.
- Produces: `Pelis182MovieBuilder`, `"pelis182"` wired in factory/registry/selector/navigation.

- [ ] **Step 1: Write failing tests in `tests/drivers/pelis182-registry.test.ts`** (covering factory/registry registration, `inferProviderFromLink` for `pelis182.net` URLs and context, legacy Megadede preservation, and v1 `getDetailPayload`/`getStreamPayload` cookie precedence on 6-char suffix Pelis182 slugs per Review Focus #5)
- [ ] **Step 2: Run test to verify FAIL**
- [ ] **Step 3: Implement wiring across Builder, Factory, Registry, ProviderSelector, and Navigation**
- [ ] **Step 4: Run targeted tests, `npx tsc --noEmit`, touched `npx eslint`, and full `npm test`**
- [ ] **Step 5: Commit** (`feat(pelis182): wire Pelis182 provider into registry, selector, and navigation`)
