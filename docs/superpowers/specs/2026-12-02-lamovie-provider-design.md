# LaMovie Provider Integration & Shared Vimeos Extractor Design

**Date:** 2026-12-02  
**Status:** Approved  
**Provider ID:** `lamovie`  
**Display Name:** `LaMovie`  
**Base URL:** `https://lamovie.org`  
**Fast API Base URL:** `https://lamovie.org/wp-api/v1`

---

## 1. Intent & The Why

Add **LaMovie (`https://lamovie.org/`)** as a first-class, isolated content provider in LissTV alongside existing providers, covering **Movies (`movies`)**, **Series (`tvshows`)**, **Anime (`animes`)**, **Novels (`novels`)**, and **Search**.

Live reconnaissance confirmed that `lamovie.org` exposes a fast, unauthenticated JSON REST API (`https://lamovie.org/wp-api/v1`, ~50ms response time, zero Cloudflare/CAPTCHA challenges, 7,500+ movies and 1,100+ series) and serves multi-quality **Dual Audio 1080p** (Español Latino + English) HLS streams primarily via **`vimeos.net`** (returning `200 OK` `#EXTM3U` manifests with `#EXT-X-MEDIA:TYPE=AUDIO`). Since `strategies/cinecalidad/extractors/vimeos.extractor.ts` already implements Vimeos extraction with duplicated Dean Edwards unpacking and a hardcoded Cinecalidad referer, this design promotes `VimeosExtractor` into the shared `strategies/_shared/extractors/` layer behind `HosterExtractor` (DIP + OCP + DRY) so both `cinecalidad` and `lamovie` share it without cross-provider imports.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Promote `VimeosExtractor` to `strategies/_shared/extractors/`:**
   - Implement `VimeosExtractor` (`name = "vimeos"`, `priority = 0`) conforming to `HosterExtractor` in `strategies/_shared/extractors/vimeos.extractor.ts`, reusing shared `unpackDeanEdwards` and `extractM3u8FromUnpacked` with injectable `referer` and `fetchFn` (plus `extractVimeosM3u8` helper).
   - Register `VimeosExtractor` in `DEFAULT_HOSTER_EXTRACTORS` (`[VimeosExtractor(0), StreamwishExtractor(1), VoeExtractor(2), VidhideExtractor(3)]`).
   - Refactor `strategies/cinecalidad/extractors/vimeos.extractor.ts` into a thin backwards-compatible adapter delegating to `strategies/_shared/extractors/vimeos.extractor.ts` (preserving `unpackVimeosPacker` and `extractVimeosM3u8(embedUrl, fetchFn)` with `CINECALIDAD_BASE_URL` default referer so all existing Cinecalidad tests pass unchanged).
2. **Implement isolated JSON-first `strategies/lamovie/` provider (`GetAll`, `GetDetail`, `GetUrl`):**
   - `types.ts`: Typed DTOs for `lamovie.org` Fast API and WP genres responses (`LaMoviePost`, `LaMoviePagination`, `LaMovieListingResponse`, `LaMovieSingleResponse`, `LaMovieEpisode`, `LaMovieEpisodesListResponse`, `LaMovieEmbed`, `LaMoviePlayerResponse`, `LaMovieWpGenre`, `LaMoviePostType`).
   - `client.ts`: `LAMOVIE_BASE_URL`, `LAMOVIE_API_BASE_URL`, `LAMOVIE_UPLOADS_BASE_URL`, `LaMovieError`, `lamovieFetchJson<T>`, and an in-memory genre map cache (`getGenreMap`) backed by `/wp-json/wp/v2/genres?per_page=100` (gracefully degrading to empty map on failure, decoding HTML entities like `&amp;`).
   - `mappers.ts`: Pure mapping functions converting `LaMoviePost` -> `MediaItem`, `LaMoviePost` + genres + seasons -> `Omit<StoredMovie, "link" | "updatedAt">`, and `LaMovieEpisode` -> `Episode` (clean image URL resolution, year extraction from `release_date` / title, duration formatting, `MAX_TAGS = 4` cap, `provider: "lamovie"` and full `context` stamping).
   - `get-all.operation.ts`: `GetAll` implementing `StrategyGetAllMovies`:
     - Routes `search` -> `/search?q=...&postType=any&page={n}&postsPerPage=24`
     - Routes `slug`: `"series"` / `"tvshows"` -> `/listing/tvshows?postType=tvshows`, `"animes"` -> `/listing/animes?postType=animes`, `"novelas"` / `"novels"` -> `/listing/novels?postType=novels`, default / `"home"` / `"movies"` / `"peliculas"` -> `/listing/movies?postType=movies`.
     - Maps `{"error": true, "message": "empty"}` to an empty `Movies` result (`{ movies: [], lastPageNumber: 1, hasMore: false }`) rather than `undefined` (avoiding false `502 UPSTREAM_ERROR` in `/api/v1/catalog`).
   - `get-detail.operation.ts`: `GetDetail` implementing `StrategyGetMovieDetails`:
     - Fetches `/single/{postType}?slug={slug}&postType={postType}`. For `/serie/<slug>` links, tries `tvshows` -> `animes` -> `novels` in sequence until a valid post (`!res.error && res.data?._id > 0`) is found.
     - For serialized content (`tvshows`, `animes`, `novels`), fetches season 1 via `/single/episodes/list?_id={postId}&season=1&page=1&postsPerPage=100` (which returns the full sorted `seasons[]` list), then fetches remaining seasons in bounded parallel batches (`CONCURRENCY = 4`) and handles multi-page seasons (`pagination.last_page > 1`) when a season exceeds 100 episodes.
     - Stores `postId` and `postType` inside `context` (for movies) and each episode's `context` (for series/anime/novels) so `GetUrl` hits `/player?postId=...` in a single request without re-querying `/single/`.
   - `get-url.operation.ts`: `GetUrl` implementing `StrategyGetUrl`:
     - Fast path: uses `options?.detailContext?.postId` (or `options?.params?.postId`) when present.
     - Fallback path (when `postId` is missing): resolves movie `postId` via `/single/movies?slug=...`, or episode `postId` via `/single/{tvshows|animes|novels}` + `/single/episodes/list?_id=...&season={s}` matching `episode_number`.
     - Fetches `/player?postId={postId}&demo=0`, filters `embeds[]` (ignoring `downloads[]`), prioritizes language preference (`LAT` / `"latino"` first, fallback to remaining languages) and extractor priority (`VimeosExtractor` -> `StreamwishExtractor` -> `VoeExtractor` -> `VidhideExtractor`), validates each candidate HLS manifest via injectable `verifyHlsManifestHealth` (reused from `strategies/_shared/embed69/vidurl.resolver.ts` or moved into `strategies/_shared/extractors/health.ts`), skips dead/502 CDNs, and returns up to 2 healthy streams formatted via `formatM3u8ProxyUrl` with `directSegments: false` and `headers: { Referer: primaryHosterReferer }`.
3. **Register `lamovie` across the platform:**
   - `builder/lamovie.build.ts` (`LaMovieBuilder`, `id = "lamovie"`, `name = "LaMovie"`).
   - `builder/factory.ts`: register `"lamovie"`, `createLaMovieContext()`, update `driver()` union.
   - `drivers/registry.ts`: register `new CachedDriverDecorator(MovieContextFactory.driver("lamovie"))`.
   - `components/ui/ProviderSelector.tsx`: add `{ id: "lamovie", name: "LaMovie" }` to fallback option lists.
   - `utils/navigation.ts`: recognize `clean.includes("lamovie")` before the `megadede` heuristic in `inferProviderFromLink`.
4. **Comprehensive unit test suite (zero live network calls):**
   - Shared `VimeosExtractor` tests in `tests/strategies/_shared/hoster-extractors.test.ts` (and verify existing `tests/strategies/cinecalidad/vimeos.extractor.test.ts` stays green).
   - `tests/strategies/lamovie/client.test.ts`, `mappers.test.ts`, `get-all.test.ts`, `get-detail.test.ts`, `get-url.test.ts`.
   - `tests/drivers/lamovie-registry.test.ts` (including v1 API cookie-selected LaMovie series `#s1-e1` anti-collision check).

### Non-Goals
- Changing `DEFAULT_PROVIDER` (LaMovie coexists alongside all existing providers).
- Supporting `downloads[]` (torrents/magnet, Mega, Mediafire, 1fichier), adult/live-tv/early-access/auth/wallet endpoints, or `videoapp.zip` interactive iframe players.
- Persisting Vimeos M3U8 manifests to MinIO (Vimeos embeds signed time-limited `?t=...&e=43200` tokens and requires `Referer: https://vimeos.net/` on segments, so streams run with `directSegments: false` through `/api/video/m3u8`).
- Modifying UI pages or layouts beyond `ProviderSelector.tsx`'s fallback list.

### Anti-Goals
- **Zero provider-to-provider imports:** `strategies/lamovie/` must NEVER import from `strategies/cinecalidad/`, `strategies/pelismart/`, or `strategies/megadede/`. Shared code lives strictly in `strategies/_shared/`.
- **Zero HTML scraping for LaMovie:** All catalog, search, detail, episode, and player data comes from the JSON REST API.
- **No `any`, `@ts-ignore`, empty `catch` blocks, or live network calls in tests.**
- **Do NOT return `undefined` on empty search (`{"error":true,"message":"empty"}`):** return an empty `Movies` object so `/api/v1/catalog` responds `200` with `items: []` instead of `502`.

---

## 3. Constraints (`AGENTS.md` & Existing Architecture)

- **Strict TypeScript:** `strict: true`, zero `any`; validate external API shapes defensively at the boundary.
- **Strategy Contracts:** Do not alter `MovieDriver`, `StrategyGetAllMovies`, `StrategyGetMovieDetails`, or `StrategyGetUrl` in `types/driver.ts`.
- **Cache Compatibility (`CachedDriverDecorator`):**
  - Cap `tags` at `MAX_TAGS = 4` (`CachedDriverDecorator` invalidates details with `> 10` tags).
  - Leave `movieUrl` undefined in `GetDetail` (store `postId` in `context.postId`).
  - Ensure `title` is non-empty and never equals `"LaMovie"`.
- **V1 Error Classification (`services/v1-catalog.service.ts`):**
  - Error messages thrown by `LaMovieError` when no playable stream is found must match `classifyStreamError` (e.g., `"Could not extract any playable HLS stream"`) so `/api/v1/stream` maps them to `422 STREAM_UNAVAILABLE`, and HTTP 404 errors attach `status: 404` to map to `404 NOT_FOUND`.
- **Test Discovery:** Test files live at most 2 levels under `tests/` (`tests/strategies/lamovie/*.test.ts`, `tests/drivers/lamovie-registry.test.ts`).

---

## 4. Approaches Considered

### Approach 1: Promote `VimeosExtractor` to `strategies/_shared/extractors/` + Pure JSON `strategies/lamovie/` Driver — Selected
- **How it works:**
  - Move Vimeos extraction into `strategies/_shared/extractors/vimeos.extractor.ts` implementing `HosterExtractor` (reusing shared `unpackDeanEdwards` and `extractM3u8FromUnpacked`, plus shared `verifyHlsManifestHealth` and `formatM3u8ProxyUrl`).
  - Keep `strategies/cinecalidad/extractors/vimeos.extractor.ts` as a thin backwards-compatible adapter delegating to `_shared`.
  - Build `strategies/lamovie/` purely on the JSON Fast API (`client.ts`, `mappers.ts`, `get-all`, `get-detail`, `get-url`) consuming `_shared` via DI.
- **Trade-offs:** Touches 1 file in `strategies/cinecalidad/extractors/` (`vimeos.extractor.ts`), but eliminates duplicated Vimeos/Dean Edwards logic, enforces SOLID/DRY, and reuses battle-tested HLS health checking across N providers.

### Approach 2: Add `VimeosExtractor` to `strategies/_shared/` Without Touching `cinecalidad` — Rejected
- **How it works:** Create `strategies/_shared/extractors/vimeos.extractor.ts` for LaMovie while leaving `strategies/cinecalidad/extractors/vimeos.extractor.ts` untouched.
- **Trade-offs:** Zero edits to `cinecalidad`, but leaves two separate Vimeos + Dean Edwards implementations in the codebase, violating DRY.

### Approach 3: Fully Self-Contained `strategies/lamovie/` Without Shared Layer — Rejected
- **How it works:** Implement Vimeos unpacking, HLS proxy formatting, and manifest health checks directly inside `strategies/lamovie/`.
- **Trade-offs:** Strictest folder isolation, but duplicates ~200 lines of extraction and stream-validation logic already maintained in `strategies/_shared/`.

---

## 5. Architecture & File Structure

```text
strategies/
├── _shared/
│   ├── extractors/
│   │   ├── types.ts                 # HosterExtractor, HosterExtractOptions
│   │   ├── dean-edwards.ts          # unpackDeanEdwards, extractM3u8FromUnpacked, isDeadCdn
│   │   ├── health.ts                # StreamHealthChecker, verifyHlsManifestHealth, formatM3u8ProxyUrl (re-exported by embed69)
│   │   ├── vimeos.extractor.ts      # VimeosExtractor (priority 0) + extractVimeosM3u8
│   │   ├── streamwish.extractor.ts  # StreamwishExtractor (priority 1)
│   │   ├── voe.extractor.ts         # VoeExtractor (priority 2)
│   │   ├── vidhide.extractor.ts     # VidhideExtractor (priority 3)
│   │   └── index.ts                 # DEFAULT_HOSTER_EXTRACTORS (includes VimeosExtractor), helpers
│   └── embed69/
│       └── vidurl.resolver.ts       # Re-exports verifyHlsManifestHealth & formatM3u8ProxyUrl from ../extractors/health
├── cinecalidad/
│   └── extractors/
│       └── vimeos.extractor.ts      # Thin backwards-compatible adapter delegating to strategies/_shared/extractors/vimeos.extractor.ts
└── lamovie/
    ├── types.ts                     # LaMovie Fast API & WP genre DTO interfaces
    ├── client.ts                    # LAMOVIE_BASE_URL, LaMovieError, lamovieFetchJson, getGenreMap
    ├── mappers.ts                   # Pure domain mappers (MediaItem, MediaDetail, Episode, image/year/tag normalization)
    ├── get-all.operation.ts         # GetAll strategy (movies, tvshows, animes, novels, search, empty handling)
    ├── get-detail.operation.ts      # GetDetail strategy (/single/{type} + parallel season episodes + genre tags)
    └── get-url.operation.ts         # GetUrl strategy (/player?postId=... -> shared HosterExtractor + HLS health check)

builder/
├── lamovie.build.ts                 # LaMovieBuilder implementing MovieBuilder<MovieContext>
└── factory.ts                       # Add "lamovie" + createLaMovieContext()

drivers/
└── registry.ts                      # Register CachedDriverDecorator(MovieContextFactory.driver("lamovie"))

components/ui/
└── ProviderSelector.tsx             # Add { id: "lamovie", name: "LaMovie" } to fallback lists

utils/
└── navigation.ts                    # Recognize "lamovie" URLs in inferProviderFromLink

tests/
├── strategies/
│   ├── _shared/
│   │   └── hoster-extractors.test.ts # Add VimeosExtractor tests
│   └── lamovie/
│       ├── client.test.ts
│       ├── mappers.test.ts
│       ├── get-all.test.ts
│       ├── get-detail.test.ts
│       └── get-url.test.ts
└── drivers/
    └── lamovie-registry.test.ts
```

---

## 6. Key Technical Specifications

### 6.1 Shared `VimeosExtractor` & Stream Health Module (`strategies/_shared/extractors/`)
- **`strategies/_shared/extractors/health.ts`:**
  - Moves `StreamHealthChecker`, `verifyHlsManifestHealth`, and `formatM3u8ProxyUrl` out of `embed69/` into a hoster-level shared module (and `embed69/vidurl.resolver.ts` + `embed69/types.ts` re-export them for 100% backwards compatibility). That way non-Embed69 providers like `lamovie` do NOT depend on `embed69/` (clean SRP!).
- **`strategies/_shared/extractors/vimeos.extractor.ts`:**
  - `VimeosExtractor` implements `HosterExtractor` (`name = "vimeos"`, `priority = 0`).
  - `canHandle(serverName, embedUrl)`: matches `vimeos` in `serverName` or `embedUrl`.
  - `extract(embedUrl, options?)`: fetches `embedUrl` with desktop `User-Agent`, optional `Referer: options?.referer`, and `AbortSignal.timeout(8_000)`. Iterates all Dean Edwards packed `<script>` blocks via `unpackDeanEdwards` + `extractM3u8FromUnpacked`, falling back to raw HTML extraction. Filters `isDeadCdn`.
  - `extractVimeosM3u8(embedUrl, options?)`: standalone helper matching the other shared extractors.
- **`strategies/cinecalidad/extractors/vimeos.extractor.ts`:**
  - Re-exports `unpackDeanEdwards as unpackVimeosPacker` and wraps `extractVimeosM3u8(embedUrl, fetchFn = fetch)` delegating to shared `extractVimeosM3u8(embedUrl, { referer: `${CINECALIDAD_BASE_URL}/`, fetchFn })`.

### 6.2 LaMovie API Client & Genre Cache (`strategies/lamovie/client.ts`)
- Constants:
  - `LAMOVIE_BASE_URL = "https://lamovie.org"`
  - `LAMOVIE_API_BASE_URL = "https://lamovie.org/wp-api/v1"`
  - `LAMOVIE_UPLOADS_BASE_URL = "https://lamovie.org/wp-content/uploads"`
  - `LAMOVIE_GENRES_ENDPOINT = "https://lamovie.org/wp-json/wp/v2/genres?per_page=100"`
- `lamovieFetchJson<T>(urlOrApiPath, options?, fetchFn = fetch)`:
  - Resolves relative paths against `LAMOVIE_API_BASE_URL`, attaches desktop `User-Agent`, `Accept: application/json`, and `Referer: https://lamovie.org/`.
  - Throws `LaMovieError` with HTTP `status` on non-OK HTTP responses or invalid JSON.
- `getGenreMap(fetchFn = fetch)`:
  - Fetches `LAMOVIE_GENRES_ENDPOINT` once per process (with a TTL of 24h in memory and injectable/resettable cache for tests), decodes basic HTML entities (`&amp;` -> `&`, `&#038;` -> `&`), returns `Map<number, string>`. On network failure, logs a warning and returns an empty `Map` without failing `GetDetail`.

### 6.2a Verified Upstream Wire Schemas (`lamovie.org/wp-api/v1`)
Verified live against `https://lamovie.org/wp-api/v1` and `/wp-json/wp/v2/genres`:

```typescript
export type LaMoviePostType = "movies" | "tvshows" | "animes" | "novels";

export interface LaMovieImages {
  poster?: string | null;   // e.g. "/thumbs/<hash>_hd.webp"
  backdrop?: string | null; // e.g. "/backdrops/<hash>.webp"
  logo?: string | null;     // e.g. "/logos/<hash>.webp"
}

export interface LaMoviePost {
  _id: number;
  title: string;            // e.g. "La caída de la ballena (2026)"
  overview?: string | null; // synopsis text
  slug: string;
  images?: LaMovieImages | null;
  rating?: string | number | null;
  imdb_rating?: string | number | null;
  genres?: number[];        // WP term IDs across /listing/*, /search, and /single/*
  type: string;             // "movies" | "tvshows" | "animes" | "novels" (filter others in /search)
  release_date?: string | null; // "YYYY-MM-DD"
  runtime?: string | number | null; // e.g. "106.0"
}

export interface LaMoviePagination {
  current_page: number;
  last_page: number;
  per_page?: number;
  total?: number;
}

export interface LaMovieListingResponse {
  error: boolean;
  message?: string;         // "empty" when search/listing has zero results
  data?: {
    posts?: LaMoviePost[];
    pagination?: LaMoviePagination;
  };
}

export interface LaMovieSingleResponse {
  error: boolean;
  message?: string;         // "404" when not found
  data?: LaMoviePost;
}

export interface LaMovieEpisode {
  _id: number;
  title: string;            // e.g. "Friends: Temporada 1 Episodio 1"
  slug: string;
  overview?: string | null;
  still_path?: string | null; // TMDB path e.g. "/Slm6IczgHJWpR4dIv33IRtNrq5.jpg"
  season_number: number;
  episode_number: number;
}

export interface LaMovieEpisodesListResponse {
  error: boolean;
  message?: string;
  data?: {
    posts?: LaMovieEpisode[];
    seasons?: Array<string | number>; // e.g. ["5", "4", "3", "2", "1"] (always returned even if requested season has 0 posts)
    pagination?: LaMoviePagination;
  };
}

export interface LaMovieEmbed {
  language?: string | null;            // e.g. "Latino - Inglés", "Subtitulado", "Castellano"
  legacyLanguageLabel?: string | null; // e.g. "latino - inglés"
  lang?: string | null;                // e.g. "latino - inglés"
  server?: string | null;              // e.g. "LaMovie", "voe", "goodstream"
  provider?: string | null;            // e.g. "lamovie"
  quality?: string | null;             // e.g. "Dual 1080p"
  url?: string | null;                 // e.g. "https://vimeos.net/embed-8qk9cev8uoem.html"
}

export interface LaMoviePlayerResponse {
  error: boolean;
  message?: string;
  data?: {
    embeds?: LaMovieEmbed[];
    downloads?: unknown[];
  };
}

export interface LaMovieWpGenre {
  id: number;
  name: string; // e.g. "Action &amp; Adventure"
}
```

### 6.3 LaMovie Domain Mappers (`strategies/lamovie/mappers.ts`)
- **Image URL resolution (`resolveLaMovieImage`):**
  - If empty -> `""`
  - If starts with `http://` or `https://` -> return as-is
  - If starts with `//` -> `https:${raw}`
  - If starts with `/thumbs/`, `/backdrops/`, `/logos/`, or `/wp-content/` -> `${LAMOVIE_UPLOADS_BASE_URL}${raw}` (avoiding double `/wp-content/uploads`)
  - Otherwise (e.g., episode `still_path` like `/Slm6IczgHJWpR4dIv33IRtNrq5.jpg`) -> `https://image.tmdb.org/t/p/w500${raw}` (for TMDB backdrop/still paths).
- **Post type & link normalization:**
  - Only catalog types (`"movies" | "tvshows" | "animes" | "novels"`) are mapped; `/search?postType=any` items with other post types (e.g. `"episodes"`, `"wwe"`) are filtered out.
  - `type === "movies"` -> app `type: "movie"`, `link: "/pelicula/${post.slug}"`
  - `type === "tvshows" | "animes" | "novels"` -> app `type: "serie"`, `link: "/serie/${post.slug}"`
  - `image`: `resolveLaMovieImage(post.images?.poster)` (fallback backdrop).
  - `backgroundImage`: `resolveLaMovieImage(post.images?.backdrop)` (fallback `image`).
  - `caption`: `post.overview?.trim() || undefined`.
  - `title`: strip trailing ` (YYYY)` from `post.title` when `year` is extracted cleanly (e.g. `"La caída de la ballena (2026)"` -> `"La caída de la ballena"`, `year: "2026"`).
  - `year`: from `post.release_date?.slice(0, 4)` (4-digit check), fallback to `\((\d{4})\)$` in `post.title`.
  - `rating`: normalized numeric string from `post.rating` (fallback `post.imdb_rating`).
  - `duration`: if `post.runtime` parses to positive integer `mins`, format `${Math.round(mins)} min`.
  - `tags`: map `post.genres` numeric IDs through `genreMap`, deduplicate, cap at `MAX_TAGS = 4`.
  - **Collision-free `context` schema (distinct keys for movies vs serialized shows vs episodes):**
    - Movies (`type === "movies"`): `{ provider: "lamovie", postId: post._id, slug: post.slug, postType: "movies" }`.
    - Serialized shows (`tvshows | animes | novels`): `{ provider: "lamovie", showPostId: post._id, slug: post.slug, postType: post.type }` — **omits `postId`** so `movie.store.ts` caching/spreading show context onto episode playback requests can never hijack an episode's `/player?postId=` lookup.
- **Episode mapping:**
  - `numberEpisode`: `String(ep.episode_number)`
  - `title`: `ep.title?.trim() || "Episodio " + ep.episode_number`, `caption: ep.overview?.trim() || ""`, `image: ep.still_path ? "https://image.tmdb.org/t/p/w500" + ep.still_path : showPoster`.
  - `link`: `/serie/${showSlug}#s${ep.season_number}-e${ep.episode_number}`
  - `context`: `{ provider: "lamovie", episodePostId: ep._id, showPostId: show._id, slug: showSlug, postType: showPostType, season: ep.season_number, episode: ep.episode_number }`.

### 6.4 LaMovie `GetAll` (`strategies/lamovie/get-all.operation.ts`)
- `POSTS_PER_PAGE = 24`.
- Routing:
  - Non-empty `search`: `/search?q=${encodeURIComponent(search.trim())}&postType=any&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`
  - `slug === "series"` or `"tvshows"`: `/listing/tvshows?postType=tvshows&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`
  - `slug === "animes"` or `"anime"`: `/listing/animes?postType=animes&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`
  - `slug === "novelas"` or `"novels"`: `/listing/novels?postType=novels&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`
  - Default (`""`, `"home"`, `"movies"`, `"peliculas"`): `/listing/movies?postType=movies&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`
  - Other custom slug (e.g. taxonomy/genre): `/listing/${cleanSlug}?postType=${cleanSlug}&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`
- Response handling:
  - If `response.error === true && response.message?.toLowerCase() === "empty"` -> return `{ movies: [], lastPageNumber: 1, hasMore: false }`.
  - Otherwise map `response.data?.posts ?? []` (deduplicated by `link`), read `lastPageNumber = response.data?.pagination?.last_page ?? pageNumber`, `hasMore = lastPageNumber > pageNumber`.
  - On network/HTTP error, log warning and return `undefined`.

### 6.5 LaMovie `GetDetail` (`strategies/lamovie/get-detail.operation.ts`)
- Normalize input `link` (strip protocol/domain, query string, hash fragment).
- Extract `cleanSlug` and infer candidate `postType` order:
  - `/pelicula/<slug>` -> `["movies"]`
  - `/anime/<slug>` -> `["animes", "tvshows", "novels"]`
  - `/serie/<slug>` -> `["tvshows", "animes", "novels"]`
- Fetch `/single/${postType}?slug=${encodeURIComponent(cleanSlug)}&postType=${postType}` across candidates until `!res.error && res.data && res.data._id > 0`. Return `undefined` if none match.
- Fetch `genreMap` in parallel (or non-blocking) to resolve `tags`.
- For serialized types (`tvshows`, `animes`, `novels`):
  - Fetch season `1` via `/single/episodes/list?_id=${post._id}&season=1&page=1&postsPerPage=100` (and paginate remaining pages if `pagination.last_page > 1`). Note: live verification confirmed `data.seasons` is always returned even when season `1` has `posts: []` (e.g., shows starting at season `0` or `2`).
  - Read `data.seasons` (`Array<string | number>`), normalize to unique numeric season numbers sorted ascending (`0, 1, 2, ...`), keep season `1` results if already returned, and fetch all remaining seasons in bounded parallel batches (`SEASON_FETCH_CONCURRENCY = 4`).
  - Sort episodes within each season by `episode_number` ascending and drop empty seasons.
- Return mapped `MediaDetail` with `provider: "lamovie"`, `movieUrl: undefined`, and collision-free `context` (`postId` for movies; `showPostId` for serialized shows).

### 6.6 LaMovie `GetUrl` (`strategies/lamovie/get-url.operation.ts`)
- Constructor accepts optional `LaMovieGetUrlDeps`: `{ fetchFn?: typeof fetch; extractors?: readonly HosterExtractor[]; validateStream?: StreamHealthChecker }`.
  - Defaults `extractors` to `DEFAULT_HOSTER_EXTRACTORS` (where `VimeosExtractor` has priority `0`) and `validateStream` to `(url, ref) => verifyHlsManifestHealth(url, ref, this.fetchFn)`.
- **Target `postId` resolution (collision-safe between show and episode IDs):**
  - First check if episode coordinates `(season, episode)` exist in `options`, `detailContext`, `params`, or `#s(\d+)-e(\d+)` in `path`:
    - **Episode branch:**
      1. Fast path: use `episodePostId` from `detailContext` / `params` (provided `detailContext.season`/`episode` match the requested coordinates when present).
      2. Lookup path: reuse `showPostId` from `detailContext` / `params` if present (skipping `/single/`!), otherwise resolve `show._id` via `/single/{tvshows|animes|novels}?slug=${slug}`; then fetch `/single/episodes/list?_id=${showId}&season=${season}&page=1&postsPerPage=100` (paginating if needed) and find the matching `episode_number` -> `ep._id`.
    - **Movie branch (no episode coordinates):**
      1. Fast path: use numeric `postId` from `detailContext` / `params`.
      2. Lookup path: resolve `movie._id` via `/single/movies?slug=${slug}&postType=movies`.
  - If `postId` cannot be resolved, throw `new LaMovieError("[LaMovie] Unable to locate postId for ...", 404)`.
- **Player & Embed resolution:**
  - Fetch `/player?postId=${postId}&demo=0`.
  - Filter `data?.embeds ?? []` (valid `http(s)` URLs).
  - Read embed language string from `embed.language || embed.lang || embed.legacyLanguageLabel || ""`.
  - Sort embeds by:
    1. Language score: matches preferred language (default `"LAT"` matching `"latino"` / `"lat"` case-insensitively) -> `2`, others -> `1`.
    2. Extractor priority (`getHosterPriority(embed.server || "", embed.url, this.extractors)` ascending — so `vimeos.net` is always tried first!).
  - For each embed matching a registered `HosterExtractor`:
    - Call `extractor.extract(embed.url, { referer: `${LAMOVIE_BASE_URL}/`, fetchFn: this.fetchFn })`.
    - Compute `hosterReferer = new URL(embed.url).origin + "/"` (e.g. `https://vimeos.net/`).
    - Verify manifest health via `this.validateStream(m3u8Url, hosterReferer)` (skipping dead/502 CDNs).
    - Collect up to 2 healthy streams (`primary`, optional `fallbackUrl`).
  - If 0 healthy streams resolve, throw `new LaMovieError("[LaMovie] Could not extract any playable HLS stream for ...", undefined)` (classified as `422 STREAM_UNAVAILABLE` by `/api/v1/stream`).
  - Return `{ url: formatM3u8ProxyUrl(primary.m3u8Url, primary.hosterReferer), fallbackUrl, directSegments: false, headers: { Referer: primary.hosterReferer } }`.

---

## 7. Decisions Made vs. Left to the Builder

### Decided Here
- Architecture: Approach 1 (promote `VimeosExtractor` + shared `health.ts` into `strategies/_shared/extractors/`, adapt `cinecalidad`'s vimeos wrapper, build JSON-first `strategies/lamovie/`).
- Provider ID `"lamovie"`, display name `"LaMovie"`, base URL `"https://lamovie.org"`, Fast API `"https://lamovie.org/wp-api/v1"`.
- Supported content: `movies`, `tvshows`, `animes`, `novels`, and `search` (`postType=any`), coexisting alongside existing providers (`DEFAULT_PROVIDER` unchanged).
- `VimeosExtractor` priority `0` in `DEFAULT_HOSTER_EXTRACTORS` (ahead of `Streamwish(1)`, `VOE(2)`, `Vidhide(3)`).
- Reuse existing cookie/SQLite anti-collision logic in `app/actions/movie.ts` and `services/v1-catalog.service.ts` plus explicit `clean.includes("lamovie")` in `utils/navigation.ts`.
- **Builder-check calls (settled and verified live):**
  - Documented exact wire JSON schemas (`images.poster`/`backdrop`, `overview`, `data.posts`, `data.seasons`, `embed.language`/`lang`) and filtered `/search?postType=any` to catalog post types (`movies`, `tvshows`, `animes`, `novels`).
  - Separated `context` keys into `postId` (movies only), `showPostId` (serialized shows), and `episodePostId` + `showPostId` (episodes) so cached show context from `movie.store.ts` or `PlayerView` page refreshes can never hijack an episode's `/player?postId=` lookup.

### Left to the Builder
- Exact internal helper decomposition inside `mappers.ts`, `client.ts`, and `get-detail.operation.ts`.
- Exact bounded-concurrency batch helper for multi-season fetching (simple chunk loop of size `4`, no external dependencies).
- Whether `getGenreMap` stores its cache on a module-level object with a `resetGenreCache()` test helper or inside an injectable `GenreCache` parameter.
