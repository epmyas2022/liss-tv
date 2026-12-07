# CineHDPlus Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `CineHDPlus` (`https://cinehdplus.stream`) as an enabled Spanish-Latino movies and series provider resolving three independent HLS video sources (`Dropload`, `Supervideo`, and `UnLimPlay` direct `cps.php`), backed by two reusable shared extractors.

**Architecture:** `strategies/_shared/extractors/` gains two provider-agnostic `HosterExtractor` implementations (`DroploadExtractor`, `SupervideoExtractor`) without altering `DEFAULT_HOSTER_EXTRACTORS`. An isolated `strategies/cinehdplus/` package implements `GetAll`, `GetDetail`, `GetUrl`, and two pure resolvers (`playlatinsrc.resolver.ts`, `unlimplay.resolver.ts`), wired into `builder/factory.ts`, `drivers/registry.ts`, `components/ui/ProviderSelector.tsx`, and `utils/navigation.ts`.

**Tech Stack:** Next.js App Router, TypeScript (`strict: true`), Cheerio, native Node `fetch`, Node native test runner (`node --import ./tests/register.mjs --test`), ESLint.

**Spec:** `docs/superpowers/specs/2026-12-07-cinehdplus-provider-design.md`

## Global Constraints

- Strict TypeScript (`strict: true`), zero `any`, zero `@ts-ignore`, zero empty `catch` blocks (`AGENTS.md`).
- Do NOT alter `MovieDriver`, `StrategyGetAllMovies`, `StrategyGetMovieDetails`, or `StrategyGetUrl` in `types/driver.ts`.
- Do NOT modify `DEFAULT_HOSTER_EXTRACTORS` in `strategies/_shared/extractors/index.ts`.
- Zero provider-to-provider imports (`strategies/cinehdplus/` depends only on `@/types/movie` and `@/strategies/_shared/`).
- Zero Cloudflare bypasses, FlareSolverr calls, Playwright launches, or live network calls in unit tests.
- Cap extracted detail `tags` at `MAX_TAGS = 4`, leave `movieUrl` undefined in `GetDetail`, and reject empty or `"cinehdplus"` titles for `CachedDriverDecorator` compatibility.
- Format all playable HLS URLs via `formatM3u8ProxyUrl` (`/api/video/m3u8?url=...&referer=...`, `directSegments: false`) so Vidstack detects HLS via `"m3u8"`.
- Conventional Commits only, no `Co-Authored-By` or AI attribution.

## Review Focus

- `playlatinsrc.co` omits `version` on TV episode sources or returns 1 healthy Latino stream alongside a healthy Subtitulado stream → treat omitted `version` as `"latino"` and stop after the first winning language tier so `fallbackUrl` never silently changes audio language (pinned in Tasks 5 & 7).
- Every CineHDPlus slug ends with `-online` (6 alphanumeric chars) and episodes append `#sN-eM`, colliding with Megadede's `/-[a-z0-9]{6}(?:#.*)?$/i` regex → `inferProviderFromLink` must resolve CineHDPlus before Megadede while preserving legacy Megadede links (pinned in Task 8).
- `unlimplay.com` emits multiple `__ulpRun` blocks (config JSON before the language map), `/mf.php` links, external third-party hosters, and potentially relative `/cps.php` URLs → skip config blocks, `/mf.php`, and external hosts, resolving only `/cps.php` URLs (pinned in Task 6).
- CineHDPlus series pages embed `"stagioni"` inside escaped Next.js RSC scripts (`\"stagioni\":[...]`) with escaped quotes inside overviews, or may omit `stagioni` on partial pages → parse multi-season `stagioni` cleanly and fall back to `ol.ce-lista` Season 1 when absent (pinned in Task 4).
- `DroploadExtractor` / `SupervideoExtractor` encounter dead-CDN URLs, `aviso.mp4` takedown placeholders, non-200 responses, or fetch errors → return `null` without throwing so upstream fallback continues (pinned in Task 1).

---

### Task 1: Shared `DroploadExtractor` and `SupervideoExtractor`

**Files:**
- Create: `strategies/_shared/extractors/dropload.extractor.ts`
- Create: `strategies/_shared/extractors/supervideo.extractor.ts`
- Modify: `strategies/_shared/extractors/index.ts:16-26`
- Test: `tests/strategies/_shared/cinehdplus-extractors.test.ts`

**Interfaces:**
- Consumes: `HosterExtractor`, `HosterExtractOptions` from `strategies/_shared/extractors/types.ts`; `unpackDeanEdwards`, `extractM3u8FromUnpacked`, `isDeadCdn` from `strategies/_shared/extractors/dean-edwards.ts`.
- Produces:
  - `export async function extractDroploadM3u8(embedUrl: string, options?: HosterExtractOptions): Promise<string | null>`
  - `export class DroploadExtractor implements HosterExtractor` (`name = "dropload"`, `priority = 4`)
  - `export async function extractSupervideoM3u8(embedUrl: string, options?: HosterExtractOptions): Promise<string | null>`
  - `export class SupervideoExtractor implements HosterExtractor` (`name = "supervideo"`, `priority = 5`)
  - Re-exported from `strategies/_shared/extractors/index.ts` without modifying `DEFAULT_HOSTER_EXTRACTORS`.

- [ ] **Step 1: Write the failing tests in `tests/strategies/_shared/cinehdplus-extractors.test.ts`**

Write unit tests using mocked `fetchFn` covering:
- `DroploadExtractor.canHandle`: matches `"dropload.io"`, `"https://dr0pstream.com/e/abc"`, `"https://r1.dropcdn.io/x"`; rejects `"voe.sx"` and `"doodstream.com"`; `priority === 4`.
- `SupervideoExtractor.canHandle`: matches `"supervideo.tv"`, `"https://superplayer.ws/e/abc"`, `"https://srv2.supercdn.ws/x"`; rejects `"streamwish.to"`; `priority === 5`.
- `extractDroploadM3u8`: unpacks a real-shaped Dean Edwards `eval(function(p,a,c,k,e,d)...)` payload yielding `https://r1.dropcdn.io/hls2/03/00016/abc_o/master.m3u8?t=tok`, verifies `Referer` header forwarding when `options.referer` is passed, and verifies direct `.m3u8` fallback when HTML is unpacked.
- `extractSupervideoM3u8`: unpacks Dean Edwards payload yielding `https://srv2.supercdn.ws/hls2/03/00016/abc_o/master.m3u8?t=tok`.
- Failure/rejection cases (Review Focus #5): returns `null` for dead-CDN embed URLs (`radiantgroveproduction.cfd`), `aviso.mp4` takedown URLs, HTTP 404/500 responses, and thrown network errors.
- Assert `DEFAULT_HOSTER_EXTRACTORS` length and names remain unchanged (`["vimeos", "streamwish", "voe", "vidhide"]`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/cinehdplus-extractors.test.ts`
Expected: FAIL (module not found for `dropload.extractor.ts` / `supervideo.extractor.ts`).

- [ ] **Step 3: Implement `DroploadExtractor`, `SupervideoExtractor`, and exports**

- Create `strategies/_shared/extractors/dropload.extractor.ts` following `vidhide.extractor.ts` style: keywords `["dropload", "dr0pstream", "dropcdn"]`, `AbortSignal.timeout(10000)`, optional `Referer` from `options?.referer`, Dean Edwards unpack via `unpackDeanEdwards` → `extractM3u8FromUnpacked` with raw HTML fallback, rejecting `isDeadCdn(url)` or `url.toLowerCase().includes("aviso.mp4")`.
- Create `strategies/_shared/extractors/supervideo.extractor.ts` with keywords `["supervideo", "superplayer", "supercdn"]`, `priority = 5`, same timeout/unpack/dead-CDN/`aviso.mp4` filtering.
- Re-export `DroploadExtractor`, `extractDroploadM3u8`, `SupervideoExtractor`, and `extractSupervideoM3u8` from `strategies/_shared/extractors/index.ts`. Leave `DEFAULT_HOSTER_EXTRACTORS` untouched.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/cinehdplus-extractors.test.ts tests/strategies/_shared/hoster-extractors.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/extractors/dropload.extractor.ts strategies/_shared/extractors/supervideo.extractor.ts strategies/_shared/extractors/index.ts tests/strategies/_shared/cinehdplus-extractors.test.ts
git commit -m "feat(extractors): add shared Dropload and Supervideo HLS extractors"
```

---

### Task 2: CineHDPlus Types and HTTP Client

**Files:**
- Create: `strategies/cinehdplus/types.ts`
- Create: `strategies/cinehdplus/client.ts`
- Test: `tests/strategies/cinehdplus/client.test.ts`

**Interfaces:**
- Consumes: none outside standard TypeScript / Node `fetch`.
- Produces:
  - In `strategies/cinehdplus/types.ts`:
    - `export interface CineHdPlusDetailContext { provider: "cinehdplus"; slug: string; upstreamPath?: string; imdbId?: string; embedUrl?: string; mediaType?: "movie" | "serie"; season?: number; episode?: number }`
    - `export interface PlayLatinSource { id?: string; name?: string; url: string; version?: string; embed?: boolean; kind?: string; rank?: number }`
    - `export interface PlayLatinEmbedResponse { ok: boolean; sources?: PlayLatinSource[]; tv?: { seasons?: Array<{ season_number: number; episodes?: Array<{ episode_number: number; sources?: PlayLatinSource[] }> }> } }`
    - `export interface ResolvedHlsStream { m3u8Url: string; hosterReferer: string }`
    - `export type UnlimplayMap = Record<string, Record<string, string>>`
  - In `strategies/cinehdplus/client.ts`:
    - `export const CINEHDPLUS_BASE_URL = "https://cinehdplus.stream"`
    - `export const CINEHDPLUS_IMG_BASE_URL = "https://img.cinehdplus.stream"`
    - `export const CINEHDPLUS_USER_AGENT: string`
    - `export class CineHdPlusError extends Error` (`readonly statusCode?: number`, `readonly url?: string`)
    - `export interface CineHdPlusFetchOptions { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; fetchFn?: typeof fetch }`
    - `export async function cineHdPlusFetch(pathOrUrl: string, options?: CineHdPlusFetchOptions): Promise<string>`

- [ ] **Step 1: Write the failing tests in `tests/strategies/cinehdplus/client.test.ts`**

Test:
- Resolves relative path `"/film"` against `CINEHDPLUS_BASE_URL` with desktop `User-Agent`, `Accept-Language: es-419,es;q=0.9`, and `Referer: https://cinehdplus.stream/`.
- Accepts absolute URLs unchanged and merges custom headers.
- Throws `CineHdPlusError` with `statusCode` and `url` on non-OK HTTP status (e.g., 404, 503).
- Throws `CineHdPlusError` on network/abort errors without leaking raw untyped errors.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/client.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `strategies/cinehdplus/types.ts` and `strategies/cinehdplus/client.ts`**

Define the exact types above in `types.ts` and implement `CineHdPlusError` and `cineHdPlusFetch` (default timeout `12_000` ms via `AbortController`, injectable `fetchFn ?? fetch`) in `client.ts`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/client.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/cinehdplus/types.ts strategies/cinehdplus/client.ts tests/strategies/cinehdplus/client.test.ts
git commit -m "feat(cinehdplus): add provider types and HTTP client"
```

---

### Task 3: CineHDPlus `GetAll` Operation (Catalog, Genres, Search & Pagination)

**Files:**
- Create: `strategies/cinehdplus/get-all.operation.ts`
- Test: `tests/strategies/cinehdplus/get-all.test.ts`

**Interfaces:**
- Consumes: `StrategyGetAllMovies`, `Movies`, `MediaItem` from `@/types/movie`; `cineHdPlusFetch`, `CINEHDPLUS_BASE_URL` from `./client`.
- Produces:
  - `export function resolveCineHdPlusListPath(query?: { slug?: string; search?: string; page?: number }): string`
  - `export function parseCineHdPlusCatalog(html: string, currentPage?: number): Movies`
  - `export class GetAll implements StrategyGetAllMovies` (constructor accepts optional `fetchFn?: typeof fetch` for DI)

- [ ] **Step 1: Write the failing tests in `tests/strategies/cinehdplus/get-all.test.ts`**

Test:
- `resolveCineHdPlusListPath`:
  - `undefined`, `""`, `"home"`, `"movies"`, `"movie"`, `"peliculas"`, `"pelicula"`, `"film"` → `"/film"` (and `"/film?page=2"` for `page: 2`).
  - `"series"`, `"serie"`, `"tv"` → `"/series"` (and `"/series?page=3"` for `page: 3`).
  - `"genero/accion"` and `"generos/accion"` → `"/genero/accion"` (and `"/genero/accion?page=2"`).
  - `{ search: "the batman", page: 1 }` → `"/buscar?q=the%20batman"` and `{ search: "the batman", page: 2 }` → `"/buscar?q=the%20batman&page=2"`.
- `parseCineHdPlusCatalog`:
  - Parses real-shaped `<div class="grid"><a class="cv" href="/film/1096831-ver-maserati-the-brothers-online" ...>` movie card and `/serie/1622-ver-supernatural-online` series card:
    - Normalizes `/film/<slug>` → `link: "/pelicula/<slug>"`, `type: "movie"`, `provider: "cinehdplus"`, `context: { provider: "cinehdplus", slug, upstreamPath: "/film/<slug>" }`.
    - Normalizes `/serie/<slug>` → `link: "/serie/<slug>"`, `type: "serie"`, `provider: "cinehdplus"`, `context: { provider: "cinehdplus", slug, upstreamPath: "/serie/<slug>" }`.
    - Normalizes comma rating `"★ 5,3"` → `"5.3"`, extracts `year`, `title`, and `image`.
    - Deduplicates cards with identical normalized `link`.
  - Pagination: `.carica a[href="/film?page=2"]` sets `hasMore: true`, `lastPageNumber: 2`; absence of next-page link sets `hasMore: false`, `lastPageNumber: currentPage`.
- `GetAll.execute`: invokes injected `fetchFn` with resolved URL and returns parsed `Movies`; returns `undefined` on fetch failure cleanly (logged, no unhandled throw).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/get-all.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `strategies/cinehdplus/get-all.operation.ts`**

Implement `resolveCineHdPlusListPath`, `parseCineHdPlusCatalog` (using `cheerio`), and `GetAll implements StrategyGetAllMovies`. Match `a.cv[href]` cards, normalize `/film/<slug>` to `/pelicula/<slug>`, `/serie/<slug>` to `/serie/<slug>`, strip trailing slashes/fragments, normalize comma ratings, deduplicate by `link`, and inspect `.carica a[href]` + `[?&]page=(\d+)` links for pagination.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/get-all.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/cinehdplus/get-all.operation.ts tests/strategies/cinehdplus/get-all.test.ts
git commit -m "feat(cinehdplus): implement GetAll catalog, genre, and search operation"
```

---

### Task 4: CineHDPlus `GetDetail` Operation (Metadata, IMDb ID & Multi-Season Episodes)

**Files:**
- Create: `strategies/cinehdplus/get-detail.operation.ts`
- Test: `tests/strategies/cinehdplus/get-detail.test.ts`

**Interfaces:**
- Consumes: `StrategyGetMovieDetails`, `StoredMovie`, `Season` from `@/types/movie`; `cineHdPlusFetch`, `CINEHDPLUS_IMG_BASE_URL` from `./client`; `CineHdPlusDetailContext` from `./types`.
- Produces:
  - `export function toCineHdPlusUpstreamPath(link: string): { upstreamPath: string; slug: string; isSeries: boolean }`
  - `export function extractCineHdPlusImdbId(html: string): { imdbId?: string; embedUrl?: string }`
  - `export function parseCineHdPlusDetail(html: string, link: string): Omit<StoredMovie, "link" | "updatedAt"> | undefined`
  - `export class GetDetail implements StrategyGetMovieDetails` (constructor accepts optional `fetchFn?: typeof fetch`)

- [ ] **Step 1: Write the failing tests in `tests/strategies/cinehdplus/get-detail.test.ts`**

Test:
- `toCineHdPlusUpstreamPath`:
  - `"/pelicula/414906-ver-the-batman-online"` → `{ upstreamPath: "/film/414906-ver-the-batman-online", slug: "414906-ver-the-batman-online", isSeries: false }`.
  - `"/serie/1622-ver-supernatural-online#s2-e5"` → `{ upstreamPath: "/serie/1622-ver-supernatural-online", slug: "1622-ver-supernatural-online", isSeries: true }`.
  - Full URL `"https://cinehdplus.stream/film/414906-ver-the-batman-online"` → same movie path.
- Movie detail parsing:
  - Extracts `title` (`"The Batman"`, stripped of `"(2022) online gratis en español"`), `caption` from JSON-LD `Movie.description`, `imdbId: "tt1877830"` and `embedUrl: "https://playlatinsrc.co/movie/tt1877830"` from `VideoObject.embedUrl`, `image` (`w500`), `backgroundImage` upgraded to `/t/p/original/`, `year: "2022"`, `rating: "7.8"`, `tags` deduplicated & capped at 4 (`MAX_TAGS = 4`), `movieUrl === undefined`, `provider: "cinehdplus"`, `context` containing `{ provider: "cinehdplus", slug, upstreamPath, imdbId, embedUrl, mediaType: "movie" }`.
  - Rejects invalid HTML whose title resolves to empty or `"CineHDPlus"` (returns `undefined`).
- Series detail parsing (Review Focus #4):
  - Parses escaped RSC `\"stagioni\":[...]` containing 2 seasons (Season 1 with `disponibili: 2`, Season 2 with `disponibili: 3`, including escaped quotes `\\"` inside `overview`, plus a `season_number: 0` specials entry that must be filtered out).
  - Enriches Season 1 episodes with titles (`"Piloto"`, `"Wendigo"` with `"1x01 · "` stripped) and thumbnails from `<ol class="ce-lista">`, and builds Season 2 episodes `1..3` with fallback titles `"Episodio 1"`..`"Episodio 3"` and season poster `https://img.cinehdplus.stream/t/p/w500...`.
  - Verifies every episode carries `link: "/serie/<slug>#s<N>-e<M>"` and `context: { provider: "cinehdplus", slug, imdbId, embedUrl, season, episode }`.
  - Fallback when `stagioni` is absent: builds Season 1 cleanly from `<ol class="ce-lista">` alone.
- `GetDetail.execute`: fetches upstream path via injected `fetchFn` and returns parsed detail; returns `undefined` on fetch error.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/get-detail.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `strategies/cinehdplus/get-detail.operation.ts`**

Implement `toCineHdPlusUpstreamPath`, `extractCineHdPlusImdbId`, `parseCineHdPlusDetail` (cheerio + safe JSON-LD parsing + bracket-balanced extraction of `"stagioni":[...]` from RSC text so escaped quotes inside `overview` never truncate the array + `ol.ce-lista` enrichment), and `GetDetail`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/get-detail.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/cinehdplus/get-detail.operation.ts tests/strategies/cinehdplus/get-detail.test.ts
git commit -m "feat(cinehdplus): implement GetDetail metadata and multi-season parser"
```

---

### Task 5: `PlayLatinSRC` Resolver

**Files:**
- Create: `strategies/cinehdplus/playlatinsrc.resolver.ts`
- Test: `tests/strategies/cinehdplus/playlatinsrc.test.ts`

**Interfaces:**
- Consumes: `HosterExtractor`, `StreamHealthChecker`, `DroploadExtractor`, `SupervideoExtractor`, `verifyHlsManifestHealth` from `@/strategies/_shared/extractors`; `PlayLatinSource`, `PlayLatinEmbedResponse`, `ResolvedHlsStream` from `./types`; `CINEHDPLUS_BASE_URL`, `CINEHDPLUS_USER_AGENT` from `./client`.
- Produces:
  - `export interface ResolvePlayLatinOptions { imdbId: string; season?: number; episode?: number; preferredLanguage?: string; extractors?: readonly HosterExtractor[]; healthChecker?: StreamHealthChecker; fetchFn?: typeof fetch }`
  - `export interface PlayLatinResolveResult { streams: ResolvedHlsStream[]; resolvedLanguage?: string; altUrl?: string }`
  - `export function normalizeLanguageKey(lang?: string): string`
  - `export async function resolvePlayLatinStreams(options: ResolvePlayLatinOptions): Promise<PlayLatinResolveResult>`

- [ ] **Step 1: Write the failing tests in `tests/strategies/cinehdplus/playlatinsrc.test.ts`**

Test (using mocked `fetchFn`, mocked extractors, and mocked `healthChecker`):
- Movie flow: fetches `https://playlatinsrc.co/movie/tt0468569?lang=latino` with `Referer: https://cinehdplus.stream/`, extracts `token`, `Set-Cookie`, and unescaped `ALT_URL` (`https://unlimplay.com/f/embed/movie/tt0468569`), posts `{ type: "movie", id: "tt0468569", token }` to `https://playlatinsrc.co/api/embed-links` with `Origin`, `Referer`, and `Cookie`.
- Extracts up to 2 healthy Latino streams from `dropload.io` (`https://dr0pstream.com/e/...`) and `supervideo.tv` (`https://superplayer.ws/e/...`), setting `hosterReferer` to `new URL(source.url).origin + "/"`, and skipping `doodstream.com` and `mixdrop.ag`.
- **Language-tier boundary (Review Focus #1):** When `latino` has 1 healthy stream (`dropload`) and `subtitulado` also has a healthy stream (`supervideo`), returns ONLY the 1 Latino stream with `resolvedLanguage: "latino"` (does NOT cross into `subtitulado` to fill the 2nd slot).
- When `latino` streams fail `healthChecker`, falls back to `castellano`, then `subtitulado`, returning the winning `resolvedLanguage`.
- Series flow (Review Focus #1): fetches `https://playlatinsrc.co/serial/tt0460681`, extracts `ALT_TV_BASE` (`https://unlimplay.com/f/embed/tv/tt0460681/`), builds `altUrl: "https://unlimplay.com/f/embed/tv/tt0460681/1/2"`, posts `{ type: "tv", id: "tt0460681", token }`, locates season 1 episode 2, and treats sources with omitted `version` as `"latino"`.
- Returns `{ streams: [], altUrl }` cleanly when token is missing or API returns `{ ok: false }` (preserving `altUrl` for UnLimPlay fallback).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/playlatinsrc.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `strategies/cinehdplus/playlatinsrc.resolver.ts`**

Implement `normalizeLanguageKey` (`"lat"` / `"latino"` / omitted → `"latino"`, `"esp"` / `"español"` / `"castellano"` → `"castellano"`, `"sub"` / `"subtitulado"` / `"vose"` → `"subtitulado"`), token/`ALT_URL`/`ALT_TV_BASE` extraction, `POST /api/embed-links`, per-tier sorting by extractor `priority` then `rank`, health verification, and early return after the first tier yielding ≥ 1 healthy stream (capped at 2). Default extractors: `[new DroploadExtractor(), new SupervideoExtractor()]`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/playlatinsrc.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/cinehdplus/playlatinsrc.resolver.ts tests/strategies/cinehdplus/playlatinsrc.test.ts
git commit -m "feat(cinehdplus): implement PlayLatinSRC embed resolver"
```

---

### Task 6: `UnLimPlay` Direct `cps.php` Fallback Resolver

**Files:**
- Create: `strategies/cinehdplus/unlimplay.resolver.ts`
- Test: `tests/strategies/cinehdplus/unlimplay.test.ts`

**Interfaces:**
- Consumes: `StreamHealthChecker`, `verifyHlsManifestHealth` from `@/strategies/_shared/extractors`; `ResolvedHlsStream`, `UnlimplayMap` from `./types`; `CINEHDPLUS_USER_AGENT` from `./client`; `normalizeLanguageKey` from `./playlatinsrc.resolver`.
- Produces:
  - `export interface ResolveUnlimplayOptions { imdbId: string; season?: number; episode?: number; altUrl?: string; preferredLanguage?: string; strictLanguage?: string; healthChecker?: StreamHealthChecker; fetchFn?: typeof fetch }`
  - `export function parseUnlimplaySourcesMap(html: string): UnlimplayMap | null`
  - `export async function resolveUnlimplayStream(options: ResolveUnlimplayOptions): Promise<ResolvedHlsStream | null>`

- [ ] **Step 1: Write the failing tests in `tests/strategies/cinehdplus/unlimplay.test.ts`**

Test (Review Focus #3):
- `parseUnlimplaySourcesMap`: ignores an earlier `__ulpRun("cfg", ["{\"on\":true,\"skip\":1}"])` config block and extracts the language-keyed `UnlimplayMap` from the second `__ulpRun("src", ["{\"latino\":{...},\"español\":{...},\"subtitulado\":{...}}"])` call.
- `resolveUnlimplayStream`:
  - Uses `altUrl` when supplied; otherwise builds `https://unlimplay.com/f/embed/movie/<imdbId>` or `https://unlimplay.com/f/embed/tv/<imdbId>/<season>/<episode>` with `Referer: https://playlatinsrc.co/`.
  - Skips `/mf.php` URLs and external hosters (`voe.sx`, `embedwish.com`, `bysejikuar.com`, `streamtape.com`, `hqq.to`), selecting only `/cps.php` URLs (including resolving relative `"/cps.php?t=abc&x=.m3u8"` against `https://unlimplay.com`).
  - Validates via `healthChecker(url, "https://unlimplay.com/", fetchFn)`; if the first `cps.php` fails health check, tries the next `cps.php` in the same language bucket.
  - When `strictLanguage: "latino"` is set and `latino` has no healthy `cps.php`, returns `null` (does NOT fall back to `castellano`/`subtitulado`).
  - When `strictLanguage` is omitted, falls back `latino` → `castellano` (mapping `"español"`) → `subtitulado`.
  - Returns `null` cleanly on HTTP error, missing `__ulpRun` map, or network error.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/unlimplay.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `strategies/cinehdplus/unlimplay.resolver.ts`**

Implement `parseUnlimplaySourcesMap` (iterating all `__ulpRun` invocations, JSON-unescaping element `[0]`, validating it parses into a plain object whose entries contain known language buckets mapping to `Record<string, string>`) and `resolveUnlimplayStream` filtering exclusively to pathname `/cps.php` on `unlimplay.com`, returning `{ m3u8Url, hosterReferer: "https://unlimplay.com/" }`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/unlimplay.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/cinehdplus/unlimplay.resolver.ts tests/strategies/cinehdplus/unlimplay.test.ts
git commit -m "feat(cinehdplus): implement UnLimPlay direct HLS fallback resolver"
```

---

### Task 7: CineHDPlus `GetUrl` Operation

**Files:**
- Create: `strategies/cinehdplus/get-url.operation.ts`
- Test: `tests/strategies/cinehdplus/get-url.test.ts`

**Interfaces:**
- Consumes: `StrategyGetUrl`, `GetUrlOptions`, `Url` from `@/types/movie`; `HosterExtractor`, `StreamHealthChecker`, `formatM3u8ProxyUrl`, `verifyHlsManifestHealth` from `@/strategies/_shared/extractors`; `CineHdPlusError`, `cineHdPlusFetch` from `./client`; `toCineHdPlusUpstreamPath`, `extractCineHdPlusImdbId` from `./get-detail.operation`; `resolvePlayLatinStreams` from `./playlatinsrc.resolver`; `resolveUnlimplayStream` from `./unlimplay.resolver`.
- Produces:
  - `export interface CineHdPlusGetUrlDeps { extractors?: readonly HosterExtractor[]; healthChecker?: StreamHealthChecker; fetchFn?: typeof fetch }`
  - `export class GetUrl implements StrategyGetUrl`

- [ ] **Step 1: Write the failing tests in `tests/strategies/cinehdplus/get-url.test.ts`**

Test:
- Fast path: uses `options.detailContext.imdbId` without refetching the CineHDPlus detail page; when `playlatinsrc` yields 2 healthy streams (Dropload + Supervideo), does NOT call `unlimplay` and returns `{ url: "/api/video/m3u8?...", fallbackUrl: "/api/video/m3u8?...", directSegments: false, headers: { Referer: "https://dr0pstream.com/" } }`.
- Single-stream + independent backup (Review Focus #1): when `playlatinsrc` yields 1 healthy Latino stream, calls `unlimplay` with `strictLanguage: "latino"` and populates `fallbackUrl` with the proxied `unlimplay.com/cps.php` URL.
- Full fallback: when `playlatinsrc` yields 0 healthy streams, calls `unlimplay` without `strictLanguage` and returns proxied `unlimplay.com/cps.php` as primary `url` with `headers: { Referer: "https://unlimplay.com/" }`.
- Detail HTML fallback: when `detailContext` is omitted, fetches `/film/<slug>` (or `/serie/<slug>` for `#s1-e3`), extracts `imdbId`, and resolves episode `(1, 3)` cleanly.
- Error handling: throws `CineHdPlusError` with `"Unable to locate IMDb ID"` when IMDb ID cannot be found, and `"Could not extract any playable HLS stream"` when both `playlatinsrc` and `unlimplay` yield 0 healthy streams.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/get-url.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `strategies/cinehdplus/get-url.operation.ts`**

Implement `GetUrl implements StrategyGetUrl` orchestrating episode-coordinate extraction (`options.season`/`episode` → `detailContext` → `params` → `#s(\d+)-e(\d+)`), IMDb ID resolution (fast path + detail HTML fallback), `resolvePlayLatinStreams`, conditional `resolveUnlimplayStream`, and `formatM3u8ProxyUrl` output formatting.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/cinehdplus/get-url.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/cinehdplus/get-url.operation.ts tests/strategies/cinehdplus/get-url.test.ts
git commit -m "feat(cinehdplus): implement GetUrl multi-source HLS orchestration"
```

---

### Task 8: Builder, Factory, Registry, ProviderSelector & Navigation Wiring

**Files:**
- Create: `builder/cinehdplus.build.ts`
- Modify: `builder/factory.ts:1-69`
- Modify: `drivers/registry.ts:14-38`
- Modify: `components/ui/ProviderSelector.tsx:93-124`
- Modify: `utils/navigation.ts:41-52,92-96`
- Test: `tests/drivers/cinehdplus-registry.test.ts`

**Interfaces:**
- Consumes: `MovieContext` from `@/strategies/context`; `MovieBuilder` from `@/types/movie`; `GetAll`, `GetDetail`, `GetUrl` from `@/strategies/cinehdplus/*`.
- Produces:
  - `export class CineHdPlusMovieBuilder implements MovieBuilder<MovieContext>` (`id = "cinehdplus"`, `name = "CineHDPlus"`)
  - `"cinehdplus"` registered in `MovieContextFactory` and `DriverRegistry`, listed in `ProviderSelector.tsx` fallback arrays, and recognized in `utils/navigation.ts`.

- [ ] **Step 1: Write the failing tests in `tests/drivers/cinehdplus-registry.test.ts`**

Test (Review Focus #2):
- `MovieContextFactory.driver("cinehdplus")` returns `id === "cinehdplus"`, `name === "CineHDPlus"`.
- `DriverRegistry.getDriver("cinehdplus")` and `DriverRegistry.getAvailableProviders()` include `{ id: "cinehdplus", name: "CineHDPlus" }`.
- `inferProviderFromLink`:
  - `"https://cinehdplus.stream/film/414906-ver-the-batman-online"` → `"cinehdplus"`.
  - `"/pelicula/414906-ver-the-batman-online"` (no context!) → `"cinehdplus"` (NOT `"megadede"` despite `-online` being 6 chars!).
  - `"/serie/1622-ver-supernatural-online#s1-e1"` (no context!) → `"cinehdplus"` (NOT `"megadede"` despite `#s1-e1` and `-online`!).
  - Legacy Megadede links `"/pelicula/la-desaparicion-3F2cYW"` and `"/serie/drake-y-josh#s3-e7"` still return `"megadede"`.
- `getPlayerHref`:
  - `"/film/414906-ver-the-batman-online"` → `"/pelicula/414906-ver-the-batman-online/player"`.
  - `"/pelicula/414906-ver-the-batman-online"` → `"/pelicula/414906-ver-the-batman-online/player"`.
  - `"/serie/1622-ver-supernatural-online#s1-e1"` → `"/serie/1622-ver-supernatural-online/player"`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/drivers/cinehdplus-registry.test.ts`
Expected: FAIL (`No builder found for provider: cinehdplus` / `"megadede"` returned instead of `"cinehdplus"`).

- [ ] **Step 3: Implement wiring across Builder, Factory, Registry, ProviderSelector, and Navigation**

- Create `builder/cinehdplus.build.ts` matching `builder/pelismart.build.ts` (`id = "cinehdplus"`, `name = "CineHDPlus"`).
- Update `builder/factory.ts`: import `CineHdPlusMovieBuilder`, add `cinehdplus` to `providers`, add `createCineHdPlusContext()`, and add `"cinehdplus"` to `driver()` parameter union.
- Update `drivers/registry.ts`: register `new CachedDriverDecorator(MovieContextFactory.driver("cinehdplus"))` inside `initialize()`.
- Update `components/ui/ProviderSelector.tsx`: add `buildProviderOption({ id: "cinehdplus", name: "CineHDPlus" })` to both initial state and fallback arrays.
- Update `utils/navigation.ts`:
  - Before the `megadede` block in `inferProviderFromLink`:
    ```typescript
    if (
      clean.includes("cinehdplus") ||
      /^\/?(?:pelicula|serie|film)\/\d+-ver-.+-online(?:$|[?#])/i.test(clean)
    ) {
      return "cinehdplus";
    }
    ```
  - In `getPlayerHref`: map `parts[0] === "film"` to `type = "pelicula"` alongside `pelicula | serie | anime`.

- [ ] **Step 4: Run targeted test and full repo verification suite**

Run:
- `node --import ./tests/register.mjs --test tests/drivers/cinehdplus-registry.test.ts`
- `npm test`
- `npm run lint`
- `npx tsc --noEmit`

Expected: All unit tests PASS (zero live network calls), ESLint passes with 0 errors, TypeScript strict check passes with 0 errors.

- [ ] **Step 5: Commit**

```bash
git add builder/cinehdplus.build.ts builder/factory.ts drivers/registry.ts components/ui/ProviderSelector.tsx utils/navigation.ts tests/drivers/cinehdplus-registry.test.ts
git commit -m "feat(cinehdplus): wire CineHDPlus provider into registry, selector, and navigation"
```
