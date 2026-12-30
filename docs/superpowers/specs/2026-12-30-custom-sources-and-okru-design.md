# Custom Sources ("Mis fuentes") + Shared OK.ru Extractor + Sequel Matching Hardening

**Date:** 2026-12-30
**Status:** Draft (pending user approval)
**Scope:** Medium project — backend SQLite store, shared `OkRuExtractor`, DuckDuckGo on-demand OK.ru suggestion helper, authenticated Server Actions, Web UI modal (detail + player), TMDB resolver & `/api/v1` priority integration, and sequel/alias matching hardening.

---

## 1. Intent & Why

Free Spanish/Latino streaming scrapers (`PoseidonHD`, `Gnula HD`, `PeliPlayHD`, `Pelis182`, `SeriesFlix`) frequently lose older classics (e.g., *El diario de un chico en apuros*, 2010, `tmdb--33217`) because third-party hosters expire inactive files, while external addons like `NoTorrent` occasionally mis-map IMDb IDs to the wrong video (e.g., playing the 2021 animated remake under `tt1196141`). At the same time, public video hosts like **OK.ru** hold thousands of working Latino classics (`ok.ru/video/...` and `ok.ru/videoembed/...`), and Liss TV already has a working OK.ru HLS extractor inside `lacartoons`.

This design gives the owner a fast, low-friction **"Mi propio proveedor"** (custom curated sources per TMDB movie or series episode) stored in SQLite, with **priority #1** across Web and Smart TV (`/api/v1`), plus an on-demand **OK.ru suggestion button** powered by DuckDuckGo HTML + `ok.ru/videoembed/<id>` metadata inspection (zero OK.ru login, zero API keys, zero automatic background scraping), and closes two matching accuracy gaps uncovered during diagnosis.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Shared `OkRuExtractor`:** Promote OK.ru extraction out of `lacartoons` into `strategies/_shared/extractors/okru.extractor.ts`, supporting `ok.ru/video/<id>`, `ok.ru/videoembed/<id>`, `odnoklassniki.ru`, and raw `<iframe src="...">` snippets, returning HLS (preferred) + MP4 candidates plus metadata (`title`, `durationSeconds`).
2. **Custom Sources SQLite Store (`custom_sources`):** Store curated source links per canonical TMDB target `(media_type, tmdb_id, season, episode)` with `label`, `language`, `source_url`, `host_name`, `duration_seconds`, and timestamps.
3. **Priority #1 Playback & Alternatives (Web + Smart TV):**
   - `resolveTmdbStream` attempts saved `custom_sources` **before** local scrapers and Stremio addons.
   - `resolveTmdbSources`, *"Probar en otro servidor"* / *"Cambiar fuente"*, and `GET /api/v1/alternatives` expose saved custom sources at the top with provider key `custom:<id>` and real TMDB poster fallback.
   - `POST /api/v1/stream` and `resolveAlternateStream` resolve `custom:<id>` (resolving fresh HLS/MP4 URLs at playback time from the stored `source_url` via `OkRuExtractor` / `DEFAULT_HOSTER_EXTRACTORS` / direct URL, so expiring CDN tokens like `okcdn.ru` always stay fresh!).
4. **Fast Manual Entry UX (Web):**
   - Single-input modal (**"Mis fuentes"**) accessible from Movie/Series Detail pages (`HeroBackdrop` / `EpisodeList`) AND from the Player error screen / `"Cambiar fuente"` drawer.
   - Accepts pasted `ok.ru` URLs, full `<iframe ...>` HTML tags, any hoster in `DEFAULT_HOSTER_EXTRACTORS`, or direct `.m3u8`/`.mp4` URLs.
   - Validates and probes stream health **before saving**, showing detected title and duration (minutes) so the user immediately confirms it is the real movie/episode and plays cleanly.
   - Optional on-demand **"🔍 Buscar en OK.ru"** button inside the modal: queries `html.duckduckgo.com` (`site:ok.ru/video <title> <year> latino`), fetches `ok.ru/videoembed/<id>` metadata in parallel for top candidates, sorts by duration proximity to TMDB runtime, and lets the user click **`+ Usar`** to fill/save with 1 click. Never runs automatically during normal playback.
5. **Access Control & SSRF Safety:**
   - All write/delete/search-assist actions require a valid PocketBase token (`verifyPbToken`).
   - Optional `CUSTOM_SOURCES_ADMIN_EMAILS` env var (comma-separated, case-insensitive). When set, only matching authenticated emails can see the management button or mutate `custom_sources`. When unset/empty, any authenticated user can manage them (default proposal — user may override).
   - Every submitted URL is normalized and checked with `validatePublicAddonUrlWithDns` (blocking loopback, RFC1918, link-local, metadata IPs, private IPv6, and non-HTTP schemes) before any outbound fetch or DB save.
6. **Sequel & Spain-Alias Matching Hardening:**
   - In `services/cross-provider.service.ts` (`scoreTitleMatch`), reject sequel-number mismatches (e.g., `"El diario de un chico en apuros"` vs `"El diario de un chico en apuros 2: Las reglas de Rodrick"`, or `"2"` vs `"3"`).
   - In `services/tmdb.service.ts` (`extractAlternativeTitles`), also include Spain (`es-ES`) translation titles alongside English (`en-US`) (e.g., `"El diario de Greg"` for `tmdb--33217`) so local providers that index under Spain titles match accurately.

### Non-Goals
- Automatic background scraping of `ok.ru` during playback or catalog browsing (risks DuckDuckGo IP rate-limiting on Contabo and noisy wrong videos).
- Using Playwright or personal `ok.ru` session cookies for search.
- Building a separate custom-sources management UI inside the Smart TV Flutter app (Smart TV automatically benefits from Priority #1 playback and `GET /api/v1/alternatives` + `POST /api/v1/stream` with the existing APK).
- Replacing existing scrapers or Stremio HTTP addons.

### Anti-Goals (Failure Conditions)
- Storing short-lived signed CDN URLs (`okcdn.ru/video.m3u8?expires=...`) in SQLite instead of the durable embed/page URL (`https://ok.ru/videoembed/<id>`), which would break after a few hours.
- Breaking existing `lacartoons` OK.ru extraction or tests.
- Allowing unauthenticated users or SSRF payloads (`http://127.0.0.1/...`, `file://...`) through Server Actions or `POST /api/v1/stream`.

---

## 3. Approaches Considered

1. **Approach 1 — Custom Sources SQLite Provider + Shared `OkRuExtractor` + On-Demand DuckDuckGo OK.ru Search Helper + Sequel Fix *(Selected)***
   - *Pros:* 0 external API keys, 0 cookies, 0 Playwright RAM overhead on Contabo, durable `ok.ru/videoembed/<id>` URLs re-extracted fresh on every play, works on both Web and existing Smart TV APK immediately, full human control so wrong animated remakes never auto-play.
   - *Trade-offs:* Requires pasting or clicking **`+ Usar`** once per missing classic title.
2. **Approach 2 — Fully Automatic OK.ru Fallback via DuckDuckGo during Playback *(Rejected)***
   - *Trade-offs:* Risk of DuckDuckGo rate-limiting Contabo's IP under repeated traffic, plus noisy OK.ru uploads (trailers, clips, sequels, foreign dubs) could still slip into auto-play.
3. **Approach 3 — Logged-In OK.ru Session Cookie / Playwright Search *(Rejected)***
   - *Trade-offs:* Live Playwright test confirmed anonymous `ok.ru/video` hits a login modal (`"Войти"`), and personal OK.ru cookies expire or trigger security locks when replayed from Contabo's datacenter IP.
4. **Approach 4 — Lightweight Local Embedding/LLM Matcher *(Rejected)***
   - *Trade-offs:* High RAM/CPU cost on Contabo, embeddings score sequel #1 vs sequel #2 at ~0.90 similarity (worse than deterministic rules), and text models cannot inspect whether an upstream Stremio video file contains the wrong movie.

---

## 4. Architecture & Data Model

### 4.1 Shared `OkRuExtractor` (`strategies/_shared/extractors/okru.extractor.ts`)
- Implements `HosterExtractor` (priority `15`, `mediaType: "hls"`) and registers in `DEFAULT_HOSTER_EXTRACTORS`.
- Helper `normalizeOkRuUrl(rawInput: string): { videoId: string; embedUrl: string } | null`:
  - Extracts `src` if `rawInput` contains `<iframe ... src="...">`.
  - Normalizes `//ok.ru/...` → `https://ok.ru/...`.
  - Accepts `ok.ru/video/<id>`, `ok.ru/videoembed/<id>`, `m.ok.ru/video/<id>`, `odnoklassniki.ru/video/<id>` (9–16 digits, ignoring query params like `?fromTime=41` or `?nochat=1`).
  - Canonical stored URL is always `https://ok.ru/videoembed/<id>`.
- Helper `fetchOkRuMetadata(embedUrl, fetchFn?)`:
  - Fetches `https://ok.ru/videoembed/<id>` and parses `data-options` → `flashvars.metadata` (handling both JSON string and object forms).
  - Returns `{ videoId, embedUrl, title, durationSeconds, hlsUrls, mp4Url }`.
- `strategies/lacartoons/extractors.ts` delegates `parseOkRuCandidatesFromHtml` / `extractOkRuCandidates` to the shared module (zero duplication, existing LACartoons tests stay green).

### 4.2 Custom Sources SQLite Store (`services/custom-source.store.ts`)
Table in existing `data/movies.db`:
```sql
CREATE TABLE IF NOT EXISTS custom_sources (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'serie')),
  tmdb_id INTEGER NOT NULL,
  season INTEGER NOT NULL DEFAULT 0,
  episode INTEGER NOT NULL DEFAULT 0,
  source_url TEXT NOT NULL,
  host_name TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'Latino',
  label TEXT NOT NULL,
  video_title TEXT NOT NULL DEFAULT '',
  duration_seconds INTEGER,
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(media_type, tmdb_id, season, episode, source_url)
);
CREATE INDEX IF NOT EXISTS idx_custom_sources_target
  ON custom_sources (media_type, tmdb_id, season, episode, created_at DESC);
```
- For movies, `season = 0` and `episode = 0` (avoids SQLite `NULL` uniqueness pitfalls).
- For series episodes, `season >= 1` and `episode >= 1`.
- Store operations: `listCustomSources(target)`, `getCustomSourceById(id)`, `upsertCustomSource(record)`, `deleteCustomSource(id)`.

### 4.3 Custom Source Resolver & Validator (`services/custom-source.service.ts`)
- **`extractInputUrl(rawInput: string): string | null`**: extracts `src` from `<iframe ...>` snippets if present, adds `https:` to protocol-relative `//...`, trims whitespace.
- **`normalizeAndClassifySourceUrl(rawInput: string)`**:
  1. Extract raw URL.
  2. Validate public URL with `validatePublicAddonUrlWithDns` (SSRF protection).
  3. If OK.ru URL → canonicalize to `https://ok.ru/videoembed/<id>`, `hostName = "OK.ru"`.
  4. Else if matches `findHosterExtractor("", url)` → `hostName = extractor.name`.
  5. Else if direct `.m3u8` / `.mp4` / `.webm` → `hostName = "Directo"`.
  6. Otherwise return clear Spanish error listing supported hosts.
- **`validateAndProbeCustomSource(rawInput, language, deps?)`**:
  - Extracts fresh playable stream(s) using `OkRuExtractor` / `DEFAULT_HOSTER_EXTRACTORS` / direct URL, checks stream health (`checkHlsManifestHealth` / `checkDirectVideoHealth`), and returns `{ normalizedUrl, hostName, mediaType, playableUrl, videoTitle, durationSeconds }`.
  - Rejects dead/403/unextractable links before saving.
- **`resolveCustomSourceStream(sourceId, deps?)`**:
  - Looks up `getCustomSourceById(sourceId)` from SQLite (never trusts client-supplied arbitrary URLs on playback!).
  - Re-extracts a fresh stream from `record.sourceUrl` at playback time (using `OkRuExtractor` / `DEFAULT_HOSTER_EXTRACTORS` / direct proxy) and wraps it with `formatM3u8ProxyUrl` or `formatDirectVideoProxyUrl` (with `Referer: "https://ok.ru/"` for OK.ru, `directSegments: false`).
  - Returns `Url` (`{ url, fallbackUrl?, referer, headers, directSegments: false }`).

### 4.4 On-Demand OK.ru Search Helper (`services/okru-search.service.ts`)
- **Only called when the user explicitly clicks `"🔍 Buscar en OK.ru"` inside the modal.**
- Builds query: `site:ok.ru/video <title> <year?> <SxxExx?> latino` (falling back without `latino` if 0 results).
- Fetches `https://html.duckduckgo.com/html/?q=...` with 6s timeout; detects CAPTCHA/rate-limit and returns a clean user-facing error (`"DuckDuckGo limitó temporalmente la búsqueda; pega tu enlace de OK.ru arriba"`) — **never** attempts to solve/bypass CAPTCHAs.
- Extracts up to 6 unique `ok.ru/video/<id>` IDs and probes `fetchOkRuMetadata("https://ok.ru/videoembed/<id>")` in parallel (`Promise.allSettled`, 5s timeout each).
- Filters out videos with no `hlsUrls` and no `mp4Url`, and sorts by:
  1. Closest match to TMDB runtime (`durationSeconds` vs `expectedRuntimeMinutes * 60`) when available (and penalizes clips `< 45 min` for movies / `< 12 min` for series).
  2. Title/year match score.
- Returns `{ candidates: Array<{ videoId, embedUrl, title, durationSeconds, hasHls }> }`.

### 4.5 Integration into TMDB Resolver & `/api/v1`
- **`services/tmdb-source-resolver.service.ts`:**
  - `resolveTmdbStream`: before iterating local `highConfidence` scrapers, queries `listCustomSources({ mediaType: input.type, tmdbId: input.tmdbId, season, episode })`. Tries each saved custom source in order via `resolveCustomSourceStream(source.id)`. First healthy stream wins immediately!
  - `resolveTmdbSources` & `resolveAlternateProvidersForAction`: prepends saved custom sources (provider key `custom:<id>`, `providerName: "Mi fuente · " + hostName`, `title: label`, `image: resolvedPoster`, `confidence: "high"`, `matchReason: "imdb_id"`) **above** local scrapers and Stremio addons. Never persisted into the 24h `tmdb_source_matches` cache (read fresh from `custom_sources` SQLite table so additions/deletions reflect immediately).
- **`services/cross-provider.service.ts` & `services/v1-catalog.service.ts`:**
  - When `provider.startsWith("custom:")`, extract `sourceId = provider.slice("custom:".length)` and resolve via `resolveCustomSourceStream(sourceId)`.
  - Because `resolveCustomSourceStream` loads the URL strictly from SQLite by `id`, `POST /api/v1/stream` with `provider: "custom:<id>"` has zero SSRF attack surface and works immediately with the existing Smart TV APK!

### 4.6 Authenticated Server Actions (`app/actions/custom-sources.ts`)
- `canManageCustomSourcesAction()` → verifies PocketBase cookie via `verifyPbToken` and checks `CUSTOM_SOURCES_ADMIN_EMAILS` (if configured). Returns `{ allowed: boolean }`.
- `listCustomSourcesAction(target)` → lists saved custom sources for a TMDB movie or episode (requires auth).
- `addCustomSourceAction({ mediaType, tmdbId, season?, episode?, rawInput, language, label? })` → verifies auth + admin check, validates & probes stream, saves to `custom_sources`, returns saved record + detected title/duration.
- `removeCustomSourceAction(id)` → verifies auth + admin check, deletes from `custom_sources`.
- `searchOkRuSuggestionsAction({ title, year?, mediaType, runtimeMinutes?, season?, episode? })` → verifies auth + admin check, runs on-demand DuckDuckGo + OK.ru embed metadata lookup.

### 4.7 Web UI (`components/ui/CustomSourcesModal.tsx`)
- Mounted in:
  1. **Detail pages** (`HeroBackdrop` for movies & series; plus quick per-episode icon/button or season/episode picker inside the modal for series).
  2. **PlayerView** (small **"+ Agregar fuente"** button in the error screen and `"Cambiar fuente"` drawer when `tmdbId` is present and user has permission).
- Only rendered when `canManageCustomSourcesAction()` returns `allowed: true`.
- After saving a source from the Player, triggers `onSourceAdded` so the player immediately refreshes alternatives (or retries playback right away!).

### 4.8 Matching Hardening (Bundled Quality Fix)
- **`services/cross-provider.service.ts` (`scoreTitleMatch`):**
  - Extract trailing/standalone sequel numbers (Arabic `2..9` or Roman `II..IX` when not part of a 4-digit year). If one title specifies a sequel number and the other has none or a different sequel number, return `0`.
  - When a candidate appends a colon subtitle (`"Title 2: Subtitle"` or `"Title: Subtitle"`) that the query does not share, apply stricter overlap ratio (`precision >= 0.65`) so base titles don't collide with sequels/spin-offs in non-strict mode.
- **`services/tmdb.service.ts` (`extractAlternativeTitles`):**
  - Extract both `en` (preferring `US`) AND `es` (`ES`) distinct translation titles (capped to 2 entries), so movies titled differently in Spain vs Latam (e.g., `"El diario de Greg"` vs `"El diario de un chico en apuros"`) are searched and matched accurately.

---

## 5. Calls Made / Left to the Builder

- **Builder call — Admin gating default:** If `CUSTOM_SOURCES_ADMIN_EMAILS` is set in `.env`, restrict management UI & mutations to those emails; if unset, allow any authenticated PocketBase user (matching how `stremio-addons.ts` works today).
- **Builder call — Series episode management:** Inside `CustomSourcesModal` when opened on a series detail page, default to Season 1 Episode 1 (or the currently active episode if opened from the Player or an Episode row) with compact `Temporada` / `Episodio` number inputs so the user can add sources for any episode without leaving the modal.
- **Left to builder:** Exact Tailwind styling matching Liss TV's dark glass aesthetic (`#131519`, `#e50914` accent, `FocusElementProvider` compatibility) and unit test fixture structure (all network calls mocked in `npm test`, zero live HTTP in tests).
