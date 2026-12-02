# Pelismart Provider Integration & Shared Hoster/Embed69 Abstraction Design

**Date:** 2026-12-02  
**Status:** Approved  
**Provider ID:** `pelismart`  
**Display Name:** `Pelismart`  
**Base URL:** `https://pelismart.mov`

---

## 1. Intent & The Why

Add **Pelismart (`https://pelismart.mov/`)** as a first-class, independent content provider in LissTV so users gain an additional catalog and playable stream collection (movies, series, anime, genres, and search) alongside existing providers.

Live reconnaissance confirmed that `pelismart.mov` returns `200 OK` server-rendered HTML without anti-bot challenges and serves a distinct frontend theme (`.card`, `.details`, `.episodios-todos`), while its playback backend uses the exact same **Embed69 `/vidurl/` AES-256-CBC protocol** and the same **three third-party video hosters** (`vidhide`, `voe`, `streamwish`) already used by `megadede`. Rather than duplicating ~350 lines of hoster extraction and cryptographic decryption across providers, this design introduces a clean, provider-agnostic shared layer (`strategies/_shared/`) behind SOLID interfaces so N providers can scale cleanly with strict Single Responsibility (SRP), Dependency Inversion (DIP), Open/Closed (OCP), and DRY principles—without any provider importing from another provider.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Provider-agnostic shared playback layer (`strategies/_shared/`):**
   - Define a `HosterExtractor` interface (`name`, `priority`, `canHandle`, `extract`) so adding new video hosters requires only adding a new extractor class and registering it (OCP), with zero `if/else` chains in `GetUrl`.
   - Extract third-party hoster extractors (`StreamwishExtractor`, `VoeExtractor`, `VidhideExtractor`), Dean Edwards unpacker, and dead-CDN filtering into `strategies/_shared/extractors/`, injecting `referer` and `fetchFn` instead of hardcoding any provider domain (DIP).
   - Extract the pure Embed69 `/vidurl/` resolver (`decryptAesLink`, payload parser, language/hoster prioritization, `/api/video/m3u8` proxy URL formatting) into `strategies/_shared/embed69/vidurl.resolver.ts`.
2. **Refactor `strategies/megadede/` to consume `strategies/_shared/`:**
   - Remove duplicated hoster and AES/stream-resolution logic from `strategies/megadede/` while keeping all Megadede-specific HTTP/HTML parsing isolated in `strategies/megadede/`.
   - Preserve backwards-compatible exports (or thin re-exports) so all existing Megadede unit tests continue passing without regressions.
3. **Implement isolated `strategies/pelismart/` provider (`GetAll`, `GetDetail`, `GetUrl`):**
   - `client.ts`: HTTP client (`pelismartFetch`), `PELISMART_BASE_URL`, typed `PelismartError`, injectable `fetchFn`.
   - `get-all.operation.ts`: Scrape `/peliculas`, `/series`, `/animes`, `/generos/<slug>`, and `/search?s=<query>` with `.card` and `.catalog__paginator` parsing; normalize `/anime/<slug>` to `/serie/<slug>` with `context.upstreamType = "anime"`.
   - `get-detail.operation.ts`: Extract metadata (title, TMDB poster/backdrop, year, rating, synopsis, genres), movie `/vidurl/` URL into `context.vidurl`, and multi-season episode lists from `.episodios-todos` for series and anime (with `/serie/` -> `/anime/` fallback).
   - `get-url.operation.ts`: Resolve `/vidurl/` from direct path, `detailContext.vidurl` fast path (avoiding extra HTML fetch), `/api/episodio/{serie|anime}/{slug}/{season}/{episode}` JSON API (supporting both `<iframe src="...vidurl...">` and `data-url="...vidurl..."`), or movie HTML fallback; delegate AES decryption and hoster extraction to `strategies/_shared/embed69/vidurl.resolver.ts` with `Referer: https://pelismart.mov/`.
4. **Register `pelismart` & prevent URL-heuristic collisions:**
   - Wire `builder/pelismart.build.ts`, `builder/factory.ts`, `drivers/registry.ts` (wrapped in `CachedDriverDecorator`), and `components/ui/ProviderSelector.tsx`.
   - Update `inferProviderFromLink` in `utils/navigation.ts` to match `pelismart` URLs explicitly before Megadede heuristics.
   - Update `getMovieUrl` in `app/actions/movie.ts` to consult the active session provider's SQLite store entry (`get(activeCookieProvider, link)`) before falling back to `getAny(link)` or `inferProviderFromLink`, preventing Megadede's legacy 6-char suffix (`-xxxxxx`) and `#sN-eM` regexes from hijacking Pelismart links when `providerHint` is absent.
   - Apply the same collision-safe precedence to `getDetailPayload` and `getStreamPayload` in `services/v1-catalog.service.ts` when an explicit `cookieProvider` is provided (preserving existing `v1-routes.test.ts` fallback behavior when `cookieProvider` is omitted).
5. **Comprehensive unit test coverage:**
   - Add unit tests with mocked HTTP responses (zero live network calls) for `strategies/_shared/`, `strategies/pelismart/` (`client`, `get-all`, `get-detail`, `get-url`), registry wiring, navigation/provider-collision handling (including v1 API cookie-selected Pelismart requests), and verify all existing tests, lint, and TypeScript strict checks pass.

### Non-Goals
- Changing `DEFAULT_PROVIDER` in `drivers/registry.ts` or `app/actions/movie.ts` (Pelismart coexists alongside existing providers).
- Refactoring UI pages, routes, or components beyond adding `{ id: "pelismart", name: "Pelismart" }` to `ProviderSelector.tsx`'s fallback option list.
- Migrating `vimeos` (Cinecalidad) or `fastream` (SeriesMetro) extractors into `strategies/_shared/` in this change (can be done independently later).
- Persisting Pelismart hoster manifests to MinIO (upstream HLS links contain time-limited CDN tokens and require hoster `Referer` headers; streams run with `directSegments: false` through `/api/video/m3u8`).

### Anti-Goals
- **Zero provider-to-provider imports:** `strategies/pelismart/` must NEVER import from `strategies/megadede/` (and vice versa). Both depend only on `@/types/movie` and `@/strategies/_shared/`.
- **Zero hardcoded provider domains in `strategies/_shared/`:** Every shared extractor and resolver receives `referer` via options.
- **Do NOT break legacy Megadede Continue Watching items:** Keep Megadede's legacy heuristic in `utils/navigation.ts` intact for links that carry no explicit provider and have no match in the active provider's cache.
- **Do NOT use `any`, `@ts-ignore`, empty `catch` blocks, or live network calls in tests** (per `AGENTS.md`).

---

## 3. Constraints (`AGENTS.md` & Existing Architecture)

- **Strict TypeScript:** `strict: true`, zero `any`; all DTOs and options explicitly typed.
- **Strategy & Driver Contracts:** Do not alter `MovieDriver`, `StrategyGetAllMovies`, `StrategyGetMovieDetails`, or `StrategyGetUrl` in `types/driver.ts`.
- **Cache Compatibility (`CachedDriverDecorator`):**
  - `CachedDriverDecorator.getDetail()` invalidates cached details if `tags.length > 10` or if `title` equals the provider display name (`"Pelismart"`). Cap extracted `tags` at `MAX_TAGS = 4` (consistent with Megadede) and validate non-empty, non-site-name titles.
  - Keep `movieUrl` undefined in `GetDetail` (store `/vidurl/` in `context.vidurl` instead) so `resolveCachedStream` never mistakes an embed page URL for a playable stream URL.
- **Test Runner:** Native Node test runner (`npm test` -> `node --import ./tests/register.mjs --test tests/**/*.test.ts tests/**/**/*.test.ts`). Note that `package.json`'s glob covers up to 2 directory levels under `tests/` (e.g., `tests/strategies/pelismart/*.test.ts` and `tests/strategies/_shared/*.test.ts`).

---

## 4. Approaches Considered

### Approach 1: Provider-Agnostic Shared Layer (`strategies/_shared/`) for Hosters + Embed69 `/vidurl/` Resolver with DI — Selected
- **How it works:**
  - Third-party hoster extractors (`vidhide`, `voe`, `streamwish`) implement a shared `HosterExtractor` interface with injectable `referer` and `fetchFn`, and a shared pure `resolveVidurlStreams` module handles Embed69 AES-256-CBC decryption, language preference sorting, hoster priority execution, dead-CDN filtering, and `/api/video/m3u8` URL formatting.
  - Both `strategies/pelismart/` and `strategies/megadede/` remain isolated to their own HTTP clients, HTML DOM parsers, and `/vidurl/` discovery logic, consuming `strategies/_shared/` via Dependency Inversion.
- **Trade-offs:** Requires a targeted refactor of `strategies/megadede/get-url.operation.ts` and `strategies/megadede/extractors/`, but eliminates ~350 lines of duplicated code, enforces OCP/DIP/SRP/DRY, and makes future providers using Embed69 or these hosters trivial to add.

### Approach 2: Share Only Hoster Extractors, Keep Embed69 `/vidurl/` Per Provider — Rejected
- **How it works:** Extract only `vidhide`, `voe`, and `streamwish` into `strategies/_shared/extractors/`, leaving AES-256-CBC decryption and language/embed looping duplicated inside both `megadede` and `pelismart`.
- **Trade-offs:** Slightly less coupling if one site changes its `/vidurl/` script format, but still duplicates ~100 lines of identical cryptographic and prioritization logic. In Approach 1, if either provider diverges later, its `GetUrl` simply swaps out the resolver call without affecting the other provider.

### Approach 3: Strict Per-Provider Duplication Inside `strategies/pelismart/` — Rejected
- **How it works:** Duplicate all 3 hoster extractors, Dean Edwards unpacker, dead-CDN filter, and AES-256-CBC resolver inside `strategies/pelismart/` without touching `strategies/megadede/`.
- **Trade-offs:** Zero edits to `megadede`, but introduces ~350 lines of duplicated code that directly contradicts DRY and increases maintenance cost whenever a hoster mirror or obfuscation format changes.

---

## 5. Architecture & File Structure

```text
strategies/
├── _shared/
│   ├── extractors/
│   │   ├── types.ts                 # HosterExtractor, HosterExtractOptions
│   │   ├── dean-edwards.ts          # unpackDeanEdwards, extractM3u8FromUnpacked, isDeadCdn, DEAD_CDNS
│   │   ├── streamwish.extractor.ts  # StreamwishExtractor (priority 1) + extractStreamwishM3u8
│   │   ├── voe.extractor.ts         # VoeExtractor (priority 2) + extractVoeM3u8
│   │   ├── vidhide.extractor.ts     # VidhideExtractor (priority 3) + extractVidhideM3u8
│   │   └── index.ts                 # DEFAULT_HOSTER_EXTRACTORS, findHosterExtractor, getHosterPriority
│   └── embed69/
│       ├── types.ts                 # Embed69Entry, Embed69LanguageGroup, ResolveVidurlOptions
│       └── vidurl.resolver.ts       # decryptAesLink, parseVidurlPayload, resolveVidurlStreams, formatM3u8ProxyUrl
├── megadede/
│   ├── extractors/                  # Thin backwards-compatible re-exports delegating to strategies/_shared/extractors/
│   ├── get-url.operation.ts         # Refactored to delegate vidurl decryption/extraction to resolveVidurlStreams
│   └── ... (client, get-all, get-detail, types unchanged)
└── pelismart/
    ├── types.ts                     # PelismartEpisodeApiResponse, PelismartDetailContext
    ├── client.ts                    # PELISMART_BASE_URL, PelismartError, pelismartFetch
    ├── get-all.operation.ts         # parsePelismartCatalog, GetAll
    ├── get-detail.operation.ts      # parsePelismartDetail, GetDetail
    └── get-url.operation.ts         # extractVidurlFromHtml, GetUrl

builder/
├── pelismart.build.ts               # PelismartMovieBuilder implementing MovieBuilder<MovieContext>
└── factory.ts                       # Add "pelismart" registration + createPelismartContext()

drivers/
└── registry.ts                      # Register CachedDriverDecorator(MovieContextFactory.driver("pelismart"))

components/ui/
└── ProviderSelector.tsx             # Add { id: "pelismart", name: "Pelismart" } to fallback lists

utils/
└── navigation.ts                    # Match "pelismart" URLs before megadede fallback in inferProviderFromLink

app/actions/
└── movie.ts                         # Prefer activeCookieProvider store lookup in getMovieUrl before getAny/heuristic

services/
└── v1-catalog.service.ts            # Prevent Megadede regex hijack on cookie-selected Pelismart requests in /api/v1/detail & /api/v1/stream

tests/
├── strategies/
│   ├── _shared/
│   │   ├── hoster-extractors.test.ts
│   │   └── vidurl.resolver.test.ts
│   └── pelismart/
│       ├── client.test.ts
│       ├── get-all.test.ts
│       ├── get-detail.test.ts
│       └── get-url.test.ts
└── drivers/
    └── pelismart-registry.test.ts
```

---

## 6. Key Technical Specifications

### 6.1 Shared Hoster Extractor Contract (`strategies/_shared/extractors/`)
```typescript
export interface HosterExtractOptions {
  referer?: string;
  fetchFn?: typeof fetch;
}

export interface HosterExtractor {
  readonly name: string;
  readonly priority: number; // Lower = higher priority (Streamwish: 1, VOE: 2, Vidhide: 3)
  canHandle(serverName: string, embedUrl?: string): boolean;
  extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null>;
}
```
- **Referer injection (DIP):**
  - `StreamwishExtractor`: tries `[originReferer, undefined, options?.referer]` (deduplicated) before FlareSolverr fallback.
  - `VoeExtractor` and `VidhideExtractor`: send `Referer: options?.referer` when provided (and omit `Referer` header if undefined, never hardcoding `"https://megadede.mobi/"`).
- **Injectable `fetchFn`:** Every extractor accepts `options?.fetchFn ?? fetch` (note: tests that monkey-patch `global.fetch` continue to work automatically when `fetchFn` is omitted).
- **Backwards compatibility for Megadede:** `strategies/megadede/extractors/{vidhide,streamwish,voe}.extractor.ts` re-export the shared functions with default `referer: MEGADEDE_BASE_URL + "/"` (or delegate directly) so all existing Megadede extractor tests stay green.

### 6.2 Shared Embed69 `/vidurl/` Resolver (`strategies/_shared/embed69/vidurl.resolver.ts`)
- `decryptAesLink(encryptedBase64, challenge, salt)`: SHA-256 key from `challenge + salt`, first 16 bytes = IV, remaining bytes = AES-256-CBC ciphertext -> UTF-8 URL.
- `parseVidurlPayload(html)`: extracts `LINK_CHALLENGE`, `LINK_SALT`, and `dataLink` JSON array (supporting standard `JSON.parse` with fallback for JS object literal syntax). Returns `null` or throws a structured error when missing.
- `resolveVidurlStreams(html, options)`:
  - `options`: `{ defaultReferer: string; preferredLanguage?: string; extractors?: readonly HosterExtractor[]; fetchFn?: typeof fetch; logPrefix?: string }`.
  - Sorts language groups: exact/substring match for `preferredLanguage` (default `"LAT"`) first -> `"LAT"` second -> remaining languages (`"JAP"`, `"SUB"`, `"ESP"`, etc.) so anime (which often only has `JAP` or `SUB`) resolves automatically.
  - Within each language group, sorts `sortedEmbeds` by matching extractor's `priority` ascending.
  - Decrypts each embed, skips `isDeadCdn`, matches a `HosterExtractor` via `canHandle(embed.servername, decryptedUrl)`, runs `extractor.extract(decryptedUrl, { referer: options.defaultReferer, fetchFn })`, skips dead-CDN outputs, and collects `{ m3u8Url, hosterReferer: new URL(decryptedUrl).origin + "/" }`.
  - Stops at the first language group yielding at least 1 valid stream; maps primary (`resolvedStreams[0]`) and optional secondary (`resolvedStreams[1]`) via `formatM3u8ProxyUrl`:
    `/api/video/m3u8?url=${encodeURIComponent(rawUrl)}&referer=${encodeURIComponent(hosterReferer)}${rawUrl.includes(".m3u8") ? "" : "&manifest=true"}`.
  - Returns `{ url: primaryProxyUrl, fallbackUrl: secondaryProxyUrl, directSegments: false, headers: { Referer: primary.hosterReferer } }`.

### 6.3 Pelismart `GetAll` (`strategies/pelismart/get-all.operation.ts`)
- **Endpoint routing:**
  - `search` (non-empty): `/search?s=${encodeURIComponent(search.trim())}&page=${pageNumber}`
  - `slug === "series"`: `/series?page=${pageNumber}`
  - `slug === "animes"`: `/animes?page=${pageNumber}`
  - Other non-empty `slug` (excluding `"home"` and `"movies"`): `/${slug.replace(/^\/+/, "")}?page=${pageNumber}` (supports e.g. `generos/dorama`, `peliculas/populares`)
  - Default (`""`, `"home"`, `"movies"`): `/peliculas?page=${pageNumber}`
- **Catalog DOM parsing (verified live on `pelismart.mov`):**
  - Container: `.card`
  - Link: `.card__title a[href]` or `.card__cover a[href]` (must contain `/pelicula/`, `/serie/`, or `/anime/`; strip domain, hash fragment `#sN-eM`, and trailing slashes)
  - Title: `.card__title a` text (fallback: `.card__cover img[alt]`)
  - Poster: `.card__cover img` (`src` or `data-src`, prepend `https:` if `//`)
  - Year: `.card__info-movies .year` text (4-digit regex fallback)
  - Rating: `.card__rate` text stripped to numeric `[0-9.]`
  - Type mapping:
    - `/pelicula/<slug>` -> `link: "/pelicula/<slug>"`, `type: "movie"`, `context: { provider: "pelismart", slug }`
    - `/serie/<slug>` -> `link: "/serie/<slug>"`, `type: "serie"`, `context: { provider: "pelismart", slug }`
    - `/anime/<slug>` -> `link: "/serie/<slug>"`, `type: "serie"`, `context: { provider: "pelismart", slug, upstreamType: "anime" }`
  - Deduplicate items by normalized `link` in case the page renders duplicate cards across carousel/grid sections.
  - Pagination: inspect `.catalog__paginator a[href]` for `[?&]page=(\d+)` and numeric text to compute `lastPageNumber` and `hasMore = lastPageNumber > currentPage`.

### 6.4 Pelismart `GetDetail` (`strategies/pelismart/get-detail.operation.ts`)
- **Fetching:** Fetches normalized path via `pelismartFetch(link)`. If fetching `/serie/<slug>` throws (e.g., 404 because upstream path is `/anime/<slug>`), automatically retries `/anime/<slug>` before returning `undefined`.
- **Metadata DOM parsing (verified live on `pelismart.mov`):**
  - `title`: `.details__title h1` (fallback `meta[property='og:title']` cleaned of site suffix); reject if empty or equals `"pelismart"`.
  - `image`: `.details__cover img` (`src` / `data-src`), fallback `meta[property='og:image']`.
  - `backgroundImage`: `.backdrop img` (`src` / `data-src`) upgraded from `/t/p/w\d+/` to `/t/p/original/` when from TMDB; fallback to `image` upgraded to `/t/p/original/`.
  - `year`: `ul.details__list a[href*='/year/']` digits, fallback `.details__title small` digits.
  - `rating`: `.rating-badge` numeric text.
  - `caption`: `.details__text-content` text (fallback `meta[name='description']`).
  - `tags`: `ul.details__list a[href*='/generos/']`, deduplicated and capped at `MAX_TAGS = 4`.
  - Type detection: `#item-context[data-type]` (`"pelicula" | "serie" | "anime"`), URL prefix (`/anime/`, `/serie/`), or presence of `.episodios-todos`.
  - **Movie `/vidurl/` extraction:** Look for `button.server-btn[data-url*='/vidurl/']` or `.player-frame iframe[src*='/vidurl/']` or `iframe[src*='/vidurl/']`. Store in `context.vidurl` (leave `movieUrl` undefined).
  - **Series/Anime episodes:** Iterate `.episodios-todos`:
    - Season number from container `id` (`season-(\d+)`) or first child `a.episode-link[data-season]` or 1-based index.
    - Each `li`:
      - `numberEpisode`: `a.episode-link[data-episode]` or parsed from `#s\d+-e(\d+)`.
      - `title`: `.epi_desc div` text, fallback `a.episode-link[aria-label]` with `\s*-\s*Temporada\s*\d+$` stripped, fallback `Episodio ${numberEpisode}`.
      - `link`: `/serie/${cleanSlug}#s${seasonNum}-e${epNum}`.
      - `image`: show poster `image`.
      - `context`: `{ season: Number(seasonNum), episode: Number(epNum), slug: cleanSlug, provider: "pelismart", ...(isAnime ? { upstreamType: "anime" } : {}) }`.
  - Top-level `provider: "pelismart"` and `context: { provider: "pelismart", slug: cleanSlug, ...(vidurl ? { vidurl } : {}), ...(isAnime ? { upstreamType: "anime" } : {}) }`.

### 6.5 Pelismart `GetUrl` (`strategies/pelismart/get-url.operation.ts`)
- **`extractVidurlFromHtml(html)` helper:** Extracts the `/vidurl/...` URL (absolute or relative) from:
  1. `data-url="([^"]*\/vidurl\/[^"]+)"`
  2. `<iframe[^>]+src=["']([^"']*\/vidurl\/[^"']+)["']`
  3. `changeServer\(['"]([^'"]*\/vidurl\/[^'"]+)['"]`
- **Vidurl discovery precedence:**
  1. `path` already contains `/vidurl/` -> use `path`.
  2. Movie fast path: `options?.detailContext?.vidurl` is a string containing `/vidurl/` and no episode coordinates were requested -> use `detailContext.vidurl`.
  3. Series/Anime episode path: coordinates `(season, episode)` found in `options`, `detailContext`, `params`, or `#s(\d+)-e(\d+)` in `path`:
     - Determine `primaryKind` (`"anime"` if `upstreamType === "anime"` or `path.includes("/anime/")`, else `"serie"`) and `fallbackKind`.
     - Call `/api/episodio/${kind}/${encodeURIComponent(slug)}/${season}/${episode}` with `Accept: application/json` and `Referer: ${PELISMART_BASE_URL}/${kind}/${encodeURIComponent(slug)}`.
     - Parse JSON (`PelismartEpisodeApiResponse`) and extract `/vidurl/` via `extractVidurlFromHtml(epData.html)`. Fallback to `fallbackKind` on failure.
  4. Movie fallback: fetch `path` via `pelismartFetch(path)` and extract `/vidurl/` via `extractVidurlFromHtml(html)`.
- **Stream resolution:**
  - Fetch the resolved `/vidurl/` URL via `pelismartFetch(vidurl, { headers: { Referer: pageReferer } })`.
  - Call `resolveVidurlStreams(vidurlHtml, { defaultReferer: `${PELISMART_BASE_URL}/`, preferredLanguage, extractors, fetchFn, logPrefix: "[Pelismart]" })`.
  - Throw `PelismartError` if `/vidurl/` cannot be found, cryptographic keys/`dataLink` are missing, or zero playable streams resolve. Keep error messages aligned with `classifyStreamError` in `services/v1-catalog.service.ts` (e.g., `"Unable to locate /vidurl/"`, `"Missing cryptographic keys"`, `"No dataLink"`, `"Could not extract any playable HLS stream"`) so `/api/v1/stream` maps unavailable streams to `422 STREAM_UNAVAILABLE`.

### 6.6 Provider Resolution & Collision Prevention
- **`utils/navigation.ts` (`inferProviderFromLink`):**
  - Check `clean.includes("pelismart")` BEFORE the `megadede` block so any absolute Pelismart URL resolves to `"pelismart"`.
  - Keep existing `context?.provider` precedence at the top and keep legacy Megadede heuristics for uncontextualized legacy items.
- **`app/actions/movie.ts` (`getMovieUrl`):**
  - Read `activeCookieProvider = await getActiveProviderId()`.
  - Resolve cached store entry as:
    `const stored = providerHint ? get(providerHint, link) : get(activeCookieProvider, link) || getAny(link);`
  - Compute `explicitProvider = providerHint || stored?.provider || inferProviderFromLink(link, options?.detailContext || options?.params);`
  - Result: A Pelismart movie/episode cached during browsing resolves to `"pelismart"` even if the player page reloads without query/context hints, while a legacy Megadede Continue Watching item (absent from Pelismart's cache) still falls through to `getAny(link)` / `inferProviderFromLink` -> `"megadede"`.
- **`services/v1-catalog.service.ts` (`getDetailPayload` & `getStreamPayload`):**
  - When `cookieProvider` is **explicitly provided** and resolves to a registered, enabled provider (`explicitCookieProvider`):
    - In `getDetailPayload`: prefer `explicitProvider ?? explicitCookieProvider ?? inferred ?? cachedProvider ?? resolveActiveProvider(...)`, matching `app/actions/movie.ts` `getDetails()`. When `cookieProvider` is omitted (`undefined`), keep existing precedence (`explicitProvider ?? inferred ?? cachedProvider ?? default`) so all existing `v1-routes.test.ts` cases stay green.
    - In `getStreamPayload`: check `resolved.getStored(explicitCookieProvider, input.link)` before `resolved.getAnyStored(input.link)` so cached Pelismart titles resolve to `"pelismart"` without Megadede heuristic hijacking, while uncached legacy links still fall through cleanly.

---

## 7. Decisions Made vs. Left to the Builder

### Decided Here
- Architecture: Approach 1 (`strategies/_shared/` with `HosterExtractor` + `resolveVidurlStreams`, both `pelismart` and `megadede` consuming it via DI with zero cross-provider imports).
- Provider ID `"pelismart"`, display name `"Pelismart"`, base URL `"https://pelismart.mov"`.
- Keep `DEFAULT_PROVIDER` unchanged (`pelismart` coexists with existing providers).
- Preserve Megadede backwards compatibility and existing tests.
- **Builder-check call (please confirm while reviewing):** Extend the provider-collision fix to `services/v1-catalog.service.ts` (`/api/v1/detail` and `/api/v1/stream`) in addition to `utils/navigation.ts` and `app/actions/movie.ts`, so cookie-selected Pelismart requests via the REST v1 API cannot be hijacked by Megadede's legacy URL regex either.

### Left to the Builder
- Exact internal helper decomposition inside each file (keeping functions small, <= 3 params or options object, early returns, strict TS).
- Exact error message strings for `PelismartError` and `VidurlResolverError` (as long as they are descriptive and typed).
- Whether `strategies/megadede/extractors/*` keep thin re-export wrappers or tests are updated alongside re-exports (as long as all existing Megadede tests pass and no duplicated extraction code remains).
- Whether `CachedDriverDecorator.getUrl()` should also pass `this.id` into `resolveCachedStream(path, this.id)` if helpful while preserving existing `cached-driver.decorator.test.ts` assertions.
