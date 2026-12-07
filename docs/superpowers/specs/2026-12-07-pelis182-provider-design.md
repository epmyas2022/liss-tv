# Pelis182 Provider Integration Design

**Date:** 2026-12-07  
**Status:** Approved  
**Size:** Project  
**Provider ID:** `pelis182`  
**Display Name:** `Pelis182`  
**Base URL:** `https://pelis182.net`

---

## 1. Intent & The Why

This is Project 2 of the two-provider redundancy roadmap (following `CineHDPlus`). Active providers in LissTV rely on third-party embed aggregators or multi-hoster chains (`embed69`, `playlatinsrc`, `fastream`, `gnula` resolvers). Adding **Pelis182 (`https://pelis182.net`)** introduces a fourth completely independent Spanish-Latino video infrastructure: **`paulinito.com` → `spark.9bg.net`**, a self-contained multi-bitrate HLS CDN (360p/480p/720p/1080p) with zero Cloudflare challenges, zero JS obfuscation, and zero overlap with any existing provider.

Live verification confirmed `200 OK` server-rendered WordPress HTML for catalog, series, genres, search, and detail pages, TMDB posters/backdrops, JSON-LD metadata, per-episode `data-iframe` player buttons (`T1X1`, `T1X2`, ...), and healthy `#EXTM3U` master/variant playlists plus `video/mp2t` segments on `spark.9bg.net`.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Implement isolated `strategies/pelis182/` provider (`GetAll`, `GetDetail`, `GetUrl`):**
   - `types.ts`: `Pelis182DetailContext`, `Pelis182EpisodeButton`, `ResolvedPelis182Stream`.
   - `client.ts`: `PELIS182_BASE_URL`, `PELIS182_USER_AGENT`, `Pelis182Error`, `pelis182Fetch` (12s timeout, `Accept-Language: es-419,es;q=0.9`, injectable `fetchFn`).
   - `get-all.operation.ts`: Route movies/home/peliculas to `/catalogo/` (`/catalogo/page/<n>/`), series to `/category/series/` (`/category/series/page/<n>/`), genres to `/category/<slug>/`, and search to `/?s=<query>` (`/page/<n>/?s=<query>`); parse `article.p182-card` cards, classify series via `.p182-card__badge` (`SERIE`) or `-temporada-\d+` slug or series route context, normalize links to `/pelicula/<slug>` and `/serie/<slug>`, and parse `nav.pagination` (`a.page-numbers`, `a.next.page-numbers`).
   - `get-detail.operation.ts`: Fetch upstream `/${slug}/`, extract metadata from `h1.watch-title`, `.watch-meta`, `.watch-rating`, `nav.watch-genres` (capped at `MAX_TAGS = 4`), `.p182ms-text`, JSON-LD `@graph` (`Movie` / `TVSeason` / `TVSeries`), TMDB `w500` poster + `w1280` backdrop upgraded to `/t/p/original/`; extract movie `paulinito.com/player/...` URL(s) into `context.playerUrl` / `context.playerUrls` (leaving `movieUrl: undefined`); parse series episodes from `.episode-row button.server-button[data-iframe]` (skipping `data-pending="true"`), grouping by season parsed from `data-episode-label` (`T(\d+)X(\d+)`).
   - `paulinito.resolver.ts`: Fetch `https://paulinito.com/player/<id>/` with `Referer: https://pelis182.net/`, extract the direct HLS `.m3u8` URL from JWPlayer `sources` (`"file":"https://...m3u8"`), reject dead CDNs / `aviso.mp4`, validate with `verifyHlsManifestHealth(m3u8Url, hosterReferer, fetchFn)`, and return `{ m3u8Url, hosterReferer }`.
   - `get-url.operation.ts`: Fast path via `detailContext.playerUrl` (or `playerUrls`) when present; fallback by fetching `/${slug}/`, locating the matching episode `button.server-button[data-iframe]` (by `(season, episode)` / `#sN-eM`) or movie `.theater__screen iframe[src]` + `.server-row button[data-iframe]`; resolve up to 2 healthy streams (if multiple server buttons exist) via `paulinito.resolver.ts` and format with `formatM3u8ProxyUrl` (`directSegments: false`).
2. **Wire `pelis182` cleanly into LissTV:**
   - Create `builder/pelis182.build.ts` (`id: "pelis182"`, `name: "Pelis182"`).
   - Register `"pelis182"` in `builder/factory.ts`, `drivers/registry.ts` (wrapped in `CachedDriverDecorator`), and `components/ui/ProviderSelector.tsx` fallback arrays.
   - Add `if (clean.includes("pelis182")) return "pelis182";` before the Megadede block in `utils/navigation.ts` (matching `pelismart`).
3. **Full mocked unit test coverage:**
   - `tests/strategies/pelis182/` (`client.test.ts`, `get-all.test.ts`, `get-detail.test.ts`, `paulinito.test.ts`, `get-url.test.ts`) and `tests/drivers/pelis182-registry.test.ts` (including v1 cookie-precedence check over Megadede legacy regex). Zero live network calls.

### Non-Goals
- Merging separate season posts (`foo-temporada-1` and `foo-temporada-2`) into a single combined series record (Pelis182 publishes each season as an independent WordPress post with its own `TVSeason` metadata and episode buttons).
- Supporting non-HLS / third-party hosters beyond `paulinito.com` (live sampling showed 100% of movies and series use `paulinito.com/player/...`).
- Changing `DEFAULT_PROVIDER` (`megadede` remains default) or persisting manifests to MinIO (`spark.9bg.net` URLs carry rotating path tokens).

### Anti-Goals
- Zero Cloudflare bypasses, FlareSolverr, or Playwright dependencies.
- Zero provider-to-provider imports (`strategies/pelis182/` depends only on `@/types/movie` and `@/strategies/_shared/extractors/index`).
- Zero `any`, `@ts-ignore`, empty `catch` blocks, or live network calls in tests (`AGENTS.md`).

---

## 3. Constraints (`AGENTS.md` & Existing Architecture)

- **Strict TypeScript:** `strict: true`, zero `any`.
- **Unchanged Driver Contracts:** Implement `StrategyGetAllMovies.operation(search?, slug?, pageNumber?)`, `StrategyGetMovieDetails.operation(link)`, and `StrategyGetUrl.operation(path, options?)` from `types/driver.ts` verbatim.
- **Domain Types (`types/domain.ts`):** `MediaItem.year` and `MediaItem.rating` are non-optional `string` (default `""`); `Season.season` is `string`; `Episode` requires `link`, `title`, `image`, `numberEpisode`, `caption`.
- **`CachedDriverDecorator` Compatibility:** Cap `tags` at `MAX_TAGS = 4`, reject empty or `"pelis182"` titles, keep `movieUrl: undefined` in `GetDetail`.
- **Vidstack HLS Detection & Error Classification:** Format streams via `formatM3u8ProxyUrl` (`directSegments: false`), and throw `Pelis182Error` with `"Unable to locate player URL"` / `"Could not extract any playable HLS stream"` aligned with `classifyStreamError` in `services/v1-catalog.service.ts`.

---

## 4. Approaches Considered

1. **Direct isolated `strategies/pelis182/` provider with dedicated `paulinito.resolver.ts` — Selected**
   - *Trade-offs:* Cleanest, smallest surface area. `paulinito.com` is Pelis182's private JWPlayer wrapper returning un-obfuscated `spark.9bg.net` HLS directly, so keeping `paulinito.resolver.ts` local to `strategies/pelis182/` avoids premature abstraction in `_shared` while still reusing `verifyHlsManifestHealth`, `formatM3u8ProxyUrl`, and `isDeadCdn` from `strategies/_shared/extractors/index`.
2. **Add `PaulinitoExtractor` to `strategies/_shared/extractors/` — Rejected**
   - *Trade-offs:* Premature abstraction — no other provider uses `paulinito.com`, and `AGENTS.md` advises abstracting only on real repetition. Can be promoted to `_shared` later if another site adopts it.

---

## 5. Architecture & File Structure

```text
strategies/
└── pelis182/
    ├── types.ts                  # Pelis182DetailContext, Pelis182EpisodeButton, ResolvedPelis182Stream
    ├── client.ts                 # PELIS182_BASE_URL, PELIS182_USER_AGENT, Pelis182Error, pelis182Fetch
    ├── paulinito.resolver.ts     # extractPaulinitoM3u8, resolvePaulinitoStream
    ├── get-all.operation.ts      # resolvePelis182ListPath, parsePelis182Catalog, GetAll
    ├── get-detail.operation.ts   # toPelis182UpstreamPath, parsePelis182Detail, parsePelis182PlayerTargets, GetDetail
    └── get-url.operation.ts      # GetUrl

builder/
├── pelis182.build.ts             # Pelis182MovieBuilder implementing MovieBuilder<MovieContext>
└── factory.ts                    # Register "pelis182" + createPelis182Context()

drivers/
└── registry.ts                   # Register CachedDriverDecorator(MovieContextFactory.driver("pelis182"))

components/ui/
└── ProviderSelector.tsx          # Add { id: "pelis182", name: "Pelis182" } to fallback lists

utils/
└── navigation.ts                 # Match "pelis182" URLs before Megadede fallback in inferProviderFromLink

tests/
├── strategies/pelis182/
│   ├── client.test.ts
│   ├── get-all.test.ts
│   ├── get-detail.test.ts
│   ├── paulinito.test.ts
│   └── get-url.test.ts
└── drivers/
    └── pelis182-registry.test.ts
```

---

## 6. Key Technical Specifications (Live-Verified)

### 6.1 `GetAll` (`strategies/pelis182/get-all.operation.ts`)
- **Endpoint routing (`resolvePelis182ListPath`):**
  - `search` (non-empty): `page > 1 ? /page/${page}/?s=${encodeURIComponent(search)} : /?s=${encodeURIComponent(search)}`.
  - `slug` in `["series", "serie", "tv"]`: `page > 1 ? /category/series/page/${page}/ : /category/series/`.
  - `slug` in `["", "home", "movies", "movie", "peliculas", "pelicula", "catalogo"]`: `page > 1 ? /catalogo/page/${page}/ : /catalogo/`.
  - `slug` starting with `"genero/"`, `"generos/"`, or `"category/"`: strip prefix → `/category/${genreSlug}/` (or `/category/${genreSlug}/page/${page}/`).
  - Any other non-empty `slug`: `/category/${slug}/` (with `/page/${page}/` when `page > 1`).
- **Card DOM parsing (`article.p182-card`, verified live):**
  - `href`: strip origin `https://pelis182.net`, leading/trailing slashes, query, and hash → `slug`. Skip non-content paths (`category/...`, `catalogo`, `feed`, `wp-json`, `page/...`).
  - Series detection: `.p182-card__badge` text includes `"serie"` (case-insensitive) OR `/-temporada-\d+$/i.test(slug)` OR `isSeriesRoute` (when scraping `/category/series/`).
  - Canonical link: `isSeries ? /serie/${slug} : /pelicula/${slug}`; `type: isSeries ? "serie" : "movie"`.
  - `title`: `h3` text (fallback `a[aria-label]`, `img[alt]` stripped of `"Póster de "`).
  - `image`: `.p182-card__image img` (`src` when non-`data:`, else `data-src`).
  - `year` & `rating`: `.p182-card__meta span` texts (4-digit year, numeric rating, defaulting to `""`).
  - Deduplicate by normalized `link`.
- **Pagination (`nav.pagination`):**
  - Inspect `a.page-numbers[href]` for `/page/(\d+)/` and numeric link text to compute `maxPage`.
  - `hasMore = $("a.next.page-numbers").length > 0 || maxPage > currentPage`; `lastPageNumber = Math.max(maxPage, currentPage)`.
  - If `pelis182Fetch` throws HTTP `404` on a paginated search page (`page > 1` with `search`), return `{ movies: [], hasMore: false, lastPageNumber: page - 1 }` cleanly instead of `undefined`.

### 6.2 `GetDetail` (`strategies/pelis182/get-detail.operation.ts`)
- **Upstream path (`toPelis182UpstreamPath`):**
  - Strip origin, `#...`, `?....`, leading `/pelicula/` or `/serie/`, and trailing slashes → `upstreamPath: /${slug}/`, `slug`, `hintIsSeries` (true if input started with `/serie/`).
- **Metadata parsing (verified live):**
  - JSON-LD `@graph`: read `Movie`, `TVSeason`, or `TVSeries` entry for fallback `name` and `description`.
  - `title`: `h1.watch-title` text (fallback `h1`, JSON-LD `name`, `meta[property="og:title"]`). Reject empty or `"pelis182"`.
  - `image`: first `img[src*="image.tmdb.org/t/p/w500/"]` (fallback `meta[property="og:image"]`, any non-icon `img`).
  - `backgroundImage`: first `img[src*="image.tmdb.org/t/p/w1280/"]` (fallback `meta[property="og:image"]` or `image`) upgraded to `/t/p/original/`.
  - `year`: 4-digit year in `.watch-meta span`.
  - `rating`: numeric value in `.watch-rating` (e.g., `"7.6"`).
  - `caption`: `.p182ms-text` text (fallback JSON-LD `description`, `meta[name="description"]`).
  - `tags`: `nav.watch-genres a, nav.watch-genres span`, deduplicated and capped at `MAX_TAGS = 4`.
- **Player & Episode extraction (`parsePelis182PlayerTargets`, verified live):**
  - Episode buttons: `.episode-row button.server-button[data-iframe]`:
    - Skip any button with `data-pending="true"`.
    - Extract iframe `src` from HTML-decoded `data-iframe` (`src="https://paulinito.com/player/..."`).
    - Parse `(season, episode)` from `data-episode-label` / `.p182-episode-label` matching `/T(\d+)\s*[xX]\s*(\d+)/` (fallback: season from slug `/-temporada-(\d+)/i` or `1`, episode = 1-based button index).
    - Group into `Season[]` (`season: String(seasonNum)`) with `Episode`:
      - `link: /serie/${slug}#s${seasonNum}-e${epNum}`
      - `title: Episodio ${epNum}`
      - `numberEpisode: String(epNum)`
      - `image: posterSrc`
      - `caption: label` (e.g., `"T1X1"`)
      - `context: { provider: "pelis182", slug, playerUrl, season: seasonNum, episode: epNum }`
  - Movie player URLs (when no episode buttons exist): collect `.theater__screen iframe[src]` plus any `.server-row:not(.episode-row) button.server-button[data-iframe]` iframe `src` URLs (deduplicated, preserving order).
  - Top-level `type`: `"serie"` if episode buttons exist, `hintIsSeries`, or JSON-LD `@type` is `TVSeason`/`TVSeries`; otherwise `"movie"`.
  - Top-level `provider: "pelis182"`, `movieUrl: undefined`, `context: { provider: "pelis182", slug, ...(playerUrl ? { playerUrl } : {}), ...(playerUrls.length > 0 ? { playerUrls } : {}), mediaType }`.

### 6.3 `Paulinito` Resolver (`strategies/pelis182/paulinito.resolver.ts`)
- **`extractPaulinitoM3u8(html)`:**
  - Match JWPlayer source `"file"\s*:\s*"(https?:\\?\/\\?\/[^"]+\.m3u8[^"]*)"` (unescaping `\/` → `/`), with fallback regex for any `https?://[^"'\s<>]+\.m3u8[^"'\s<>]*`.
  - Reject `isDeadCdn(url)` or `aviso.mp4`.
- **`resolvePaulinitoStream(playerUrl, options)`:**
  - `GET` `playerUrl` with `User-Agent: PELIS182_USER_AGENT`, `Referer: https://pelis182.net/`, 10s timeout.
  - Extract `m3u8Url` via `extractPaulinitoM3u8(html)`.
  - Compute `hosterReferer = new URL(playerUrl).origin + "/"` (i.e., `"https://paulinito.com/"`).
  - Validate with `healthChecker(m3u8Url, hosterReferer, fetchFn)` (`verifyHlsManifestHealth`).
  - Return `{ m3u8Url, hosterReferer }` or `null` on failure.

### 6.4 `GetUrl` (`strategies/pelis182/get-url.operation.ts`)
1. Extract `(season, episode)` from `options.season`/`episode`, `options.detailContext`, `options.params`, or `#s(\d+)-e(\d+)` in `path`.
2. **Candidate player URL discovery:**
   - Fast path: if `detailContext.playerUrl` (string) or `detailContext.playerUrls` (string[]) is present AND either no episode coordinates were requested OR `detailContext.season === season && detailContext.episode === episode` → use those player URLs directly (zero extra fetch to `pelis182.net`!).
   - Fallback: fetch `/${slug}/` via `pelis182Fetch`, run `parsePelis182PlayerTargets(html, slug)`:
     - If `(season, episode)` requested, match the episode entry with matching `(season, episode)` (or fallback to matching `episode` if single season on page).
     - Otherwise use the movie `playerUrls`.
3. If no candidate player URLs exist, throw `new Pelis182Error("Unable to locate player URL for ...")`.
4. Resolve up to 2 healthy streams via `resolvePaulinitoStream` (skipping duplicate `m3u8Url`s).
5. If 0 healthy streams resolve, throw `new Pelis182Error("Could not extract any playable HLS stream from Pelis182 ...")`.
6. Format via `formatM3u8ProxyUrl` and return `{ url, fallbackUrl?, directSegments: false, headers: { Referer: primary.hosterReferer } }`.

---

## 7. Decisions Made vs. Left to the Builder

### Decided Here
- Provider ID `"pelis182"`, display name `"Pelis182"`, base URL `"https://pelis182.net"`.
- Keep `paulinito.resolver.ts` local to `strategies/pelis182/` (no premature `_shared` abstraction) while reusing shared `verifyHlsManifestHealth`, `formatM3u8ProxyUrl`, and `isDeadCdn`.
- Keep Pelis182's per-season WordPress post structure as-is (do not attempt cross-post season merging).
- Skip `data-pending="true"` episode buttons so unreleased placeholders never break playback.
- Handle `404` on out-of-range paginated search pages (`/?s=...` page > 1) as empty end-of-results `{ movies: [], hasMore: false }` rather than upstream error.

### Left to the Builder
- Exact internal helper decomposition and naming inside `get-all.operation.ts`, `get-detail.operation.ts`, and `paulinito.resolver.ts` (following `AGENTS.md`).
- Exact timeout values per request (e.g., 12s catalog/detail, 10s paulinito player, 4s HLS health check).
