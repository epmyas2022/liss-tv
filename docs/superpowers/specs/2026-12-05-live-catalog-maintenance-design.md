# Curated Live TV Catalog & Weekly Maintenance Design

**Date:** 2026-12-05
**Status:** Approved

## 1. Intent & Why

Today, `liss-tv` serves four manually gathered M3U playlists in `data/` (`espanol.m3u`, `deportes.m3u`, `infantiles.m3u`, `sky.m3u`) totaling ~1,800 channels. That setup has four recurring problems:

1. **Links decay every week.** Running `npm run live:clean` only deletes dead links, so playlists shrink over time without replenishing dead channels.
2. **Unwanted noise & non-Latino streams.** GitHub discovery (`npm run live:discover`) pulls large multi-country playlists with channels from regions the user does not watch (other Latin American local TV, Spain, Europe, Australia, etc.).
3. **Missing well-known channels.** Key channels the user wants—El Salvador national TV, Sky Sports HD, HBO, Multipremier, Fox/Star, major movie/cable channels, and major sports/kids channels—are missing or hard to keep alive.
4. **Duplicates & SD quality.** The same channel appears multiple times under different URLs or naming variants (`ESPN`, `ESPN HD`, `ESPN (720p)`), and there is no real HD resolution detection or prioritization.

This project replaces ad-hoc multi-file playlists with a **declarative, curated channel catalog** and a **weekly maintenance CLI (`npm run live:maintain`)** scheduled via **Dokploy Scheduled Jobs** every Sunday. The job verifies existing streams, discovers fresh candidates for dead/missing/SD channels, keeps strictly Latino Spanish & El Salvador channels defined in the catalog, eliminates duplicates by design, prioritizes real HD quality, and writes a single clean consolidated playlist (`data/canales.m3u`).

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Single consolidated playlist:** Output one clean, grouped playlist at `data/canales.m3u` (consumed by `LIVE_PLAYLISTS=Principal=./data/canales.m3u` in Dokploy).
- **Declarative channel whitelist:** Define all allowed channels in a user-editable JSON catalog (`data/live-catalog.json`, with a built-in default at `config/live-catalog.default.json`). Only channels listed in the catalog enter the final playlist.
- **Initial curated catalog included:** Ship a well-curated default catalog covering:
  - **El Salvador** national channels (e.g., Canal 2, Canal 4, Canal 6, Canal 10, Canal 12, Canal 19, Canal 21, Canal 33, TCS+, Megavisión, etc.).
  - **Deportes** (ESPN, ESPN 2/3/4/5/6/7, FOX Sports 1/2/3/Premium, Sky Sports, TUDN, Claro Sports, TNT Sports, TyC Sports, DSports, Win Sports, GolTV, beIN Sports en Español).
  - **Cine y Series** (HBO, HBO 2, HBO Plus, HBO Family, HBO Signature, HBO Mundi, HBO Pop, HBO Xtreme, Multipremier, Cinemax, TNT, TNT Series, Warner Channel, Star Channel / Fox, Cinecanal, Universal TV, Studio Universal, AXN, Space, Sony Channel, FX, Golden, Golden Plus, Golden Edge, AMC, Paramount Network, Syfy, De Película).
  - **Entretenimiento y Documentales** (Discovery Channel, Discovery H&H, Discovery Turbo, Animal Planet, National Geographic, History, History 2, A&E, TLC, Comedy Central, Distrito Comedia, Las Estrellas, Telemundo, Univisión).
  - **Infantiles** (only well-known channels: Cartoon Network, Disney Channel, Disney Jr, Nickelodeon, Nick Jr, Discovery Kids, Cartoonito/Boomerang, Tooncast).
- **Strict Latino/Spanish filtering:** Exclude non-Spanish languages (English, German, Portuguese/Brazil, Macedonian, French, etc.) and Spain-specific feeds (`.es`, `España`, `Movistar`, etc.) unless explicitly allowed on a channel entry.
- **Real HD detection & prioritization:** Inspect HLS `#EXT-X-STREAM-INF` (`RESOLUTION=WxH`, `BANDWIDTH=`) during probing and combine with name/tag hints (`4K/2160p`, `FHD/1080p`, `HD/720p`, `SD/480p`). Always rank real probed resolution above untrusted name tags.
- **Zero duplicates by design:** Each canonical channel in the catalog resolves to at most **one** winning stream in `data/canales.m3u`.
- **Dead replacement & HD upgrades:** Keep alive existing streams as seed candidates; replace dead channels automatically; upgrade alive SD streams when a verified HD candidate is found.
- **Dokploy Scheduled Job ready:** Provide `npm run live:maintain` (bundled via `esbuild` to `dist/maintain-m3u.js`) ready to run inside the existing Docker image on a Sunday cron schedule in Dokploy, plus a structured JSON report (`data/live-maintenance-report.json`).

### Non-Goals
- No in-process scheduler in `instrumentation.ts` (user explicitly chose Dokploy native Schedules).
- No UI or API changes to Next.js (`LiveCatalogService` already consumes any M3U configured in `LIVE_PLAYLISTS`).
- No private/paid IPTV credential scraping or DRM bypassing.
- No automatic deletion of legacy `data/*.m3u` files (user removes them after switching `LIVE_PLAYLISTS`).

### Anti-Goals
- Allowing random unrequested country channels or filler channels into `data/canales.m3u`.
- Overwriting a working `data/canales.m3u` with an empty or severely degraded file when GitHub rate limits or transient network failures occur.
- Breaking existing `npm run live:clean` or `npm run live:discover` CLI behavior.

## 3. Constraints

- **Repository conventions (`AGENTS.md`):** TypeScript `strict`, no `any`, Strategy pattern for discovery sources (`PlaylistDiscoveryStrategy` + `DiscoveryRegistry`), small single-responsibility modules, runtime validation at external boundaries (catalog JSON), and unit tests with mocked network responses (no live HTTP calls in tests).
- **Docker / Dokploy runtime:** Production runs from `.docker/Dockerfile` standalone image with `/app/data` mounted as a persistent volume. `config/live-catalog.default.json` must be copied into the Docker image so the command works out of the box even on a fresh `/app/data` volume, while `/app/data/live-catalog.json` takes precedence if present.
- **GitHub token:** Discovery uses a read-only `GITHUB_TOKEN` (from environment variable in Dokploy or `.env.local` locally via existing `resolveGitHubToken`). Discovery must still degrade gracefully if GitHub rate-limits or token is absent.

## 4. Approaches Considered

### Approach 1 — Declarative Curated Catalog (Whitelist) + Multi-Source HD/Latino Maintenance *(Selected)*
- A single editable JSON catalog defines the exact channels, groups, and matching aliases.
- `npm run live:maintain` probes existing channels + discovers fresh candidates from curated public Latino/El Salvador sources and targeted GitHub queries, filters strictly against the catalog + Latino rules **before** probing, detects real HD resolution in the prober, and picks the single best live stream per canonical channel.
- **Trade-offs:** Complete control over what exists, zero filler, structural deduplication, and clear weekly visibility of missing channels. Adding a new channel requires adding an entry to the JSON catalog.

### Approach 2 — Hybrid (Priority Catalog + Open Filtered Discovery)
- Uses the catalog for priority channels while also admitting extra channels matching language/category heuristics.
- **Trade-offs:** Discovers unrequested channels automatically, but reintroduces filler channels the user explicitly wants to avoid and makes free-form name deduplication error-prone.

### Approach 3 — Heuristic Dedup & Filters on Existing `live:clean` / `live:discover`
- Adds regex language filters, fuzzy name dedup, and HD sorting to the current scripts without a catalog.
- **Trade-offs:** Fastest to build, but does not solve missing known channels or prevent unwanted country/filler channels from cluttering the list.

**Why Approach 1 was selected:** The user explicitly wants to define the exact set of available channels, avoid loading/searching channels they don't care about, consolidate into one clean M3U playlist, eliminate duplicates, and always prefer HD Latino streams.

## 5. Architecture & Design Decisions

### 5.1 Consolidated Output & Catalog Resolution
- **Default output:** `data/canales.m3u` (overridable via `--output`).
- **Catalog resolution order:**
  1. Explicit `--catalog <path>` CLI flag
  2. `data/live-catalog.json` (user-editable file on the Dokploy persistent volume)
  3. `config/live-catalog.default.json` (shipped in the repo and copied into the Docker image)
- **Catalog JSON schema (validated at load time):**
  - `version`: schema version (`1`)
  - `sources`:
    - `curatedUrls`: array of `{ name, url, regionHint? }` for reliable public M3U sources (e.g., El Salvador & Latino public playlists)
    - `githubQueries`: array of `{ query, days?, maxRepos?, maxFiles? }` for targeted GitHub discovery (e.g., `"el salvador"`, `"latino"`, `"deportes latino"`, `"hbo latino"`, `"sky sports latino"`)
  - `globalExcludePatterns`: default regex/token exclusions for non-Latino / Spain / unwanted regions (e.g., `españa`, `spain`, `.es`, `brasil`, `portugal`, `germany`, `uk`, `france`, `italy`, `macedonia`, `australia`, `radio`, etc.)
  - `channels`: ordered array of canonical channel definitions:
    - `id`: unique kebab-case slug (e.g. `hbo`, `espn-2`, `canal-2-sv`, `sky-sports-hd`)
    - `name`: clean display name emitted to M3U (e.g. `HBO`, `ESPN 2`, `Canal 2`, `Sky Sports`)
    - `group`: M3U `group-title` (e.g. `El Salvador`, `Deportes`, `Cine y Series`, `Entretenimiento`, `Infantiles`)
    - `aliases`: array of normalized match phrases (e.g. `["hbo", "hbo latino", "hbo latam", "hbo este", "hbo oeste"]`)
    - `excludeAliases` *(optional)*: terms that disqualify a match for this specific channel (e.g. `["hbo 2", "hbo plus", "hbo family"]` on `hbo` if needed beyond exact/boundary matching)
    - `allowSpain` *(optional boolean, default `false`)*: opt-in if a specific channel should allow `.es` feeds
    - `logo` *(optional string)*: preferred `tvg-logo` URL (falls back to winning candidate's logo if omitted)

### 5.2 Discovery Strategy Extension
- Keep `PlaylistDiscoveryStrategy` and `DiscoveryRegistry` in `lib/live-tv/discovery/`.
- Add a new strategy `CuratedUrlDiscovery` implementing `PlaylistDiscoveryStrategy` that returns the configured `curatedUrls` from the catalog as `DiscoveredPlaylist` items.
- Run targeted GitHub discovery (`GitHubRepoDiscovery` + `GitHubCodeDiscovery`) across `sources.githubQueries`, deduplicating downloaded playlist URLs and respecting GitHub rate limits gracefully (warnings instead of aborting the whole run).

### 5.3 Pre-Probe Matching & Latino Filter
- **Filter before probing:** Raw entries from all downloaded playlists are filtered through:
  1. Existing `isRadioEntry` filter
  2. Latino / region filter (rejects `globalExcludePatterns` and non-Latino country/language markers unless `allowSpain` is set on the matched channel)
  3. Canonical catalog matcher (normalizes name and `tvg-id` by lowercasing, stripping accents, quality tags like `1080p`/`HD`/`FHD`/`SD`, bracketed tags like `[Not 24/7]`, `[Geo-blocked]`, emojis, and leading channel numbers; matches against channel `aliases` using token/word boundaries so `ESPN` never collides with `ESPN 2` or `ESPN Deportes`)
- **Why pre-filter before probing:** Discovered playlists often contain 5,000–20,000 raw entries. Matching against the catalog first cuts probing down to only the candidates for channels the user actually wants, making Sunday runs fast and reliable.

### 5.4 Real HD Detection in `prober.ts`
- Extend `ChannelProbeResult` in `lib/live-tv/types.ts` with optional quality metadata:
  - `resolutionHeight?: number` (e.g. `2160`, `1080`, `720`, `576`, `480`)
  - `bandwidth?: number`
- In `lib/live-tv/prober.ts`, when `isMasterPlaylist(mediaBody)` is true:
  - Parse all `#EXT-X-STREAM-INF` blocks for `RESOLUTION=WxH` and `BANDWIDTH=`.
  - Select the highest-resolution variant (tie-broken by highest bandwidth; falling back to first URI if no attributes exist) as the variant to verify, and record its `resolutionHeight` and `bandwidth` on the probe result.
  - Keep backward compatibility for `clean-m3u.ts` and `discover-m3u.ts` (all new fields are optional).
- Combine probed `resolutionHeight` with metadata/name quality hints (`4K/UHD/2160p` → 2160, `FHD/1080p` → 1080, `HD/720p` → 720, `SD/480p/576p` → 480, `360p/240p` → 360), always trusting probed `resolutionHeight` over name tags when both exist.

### 5.5 Candidate Ranking, Deduplication & Seed Preservation
- **Seed ingestion:**
  - Always load existing `data/canales.m3u` (if it exists) as seed candidates.
  - On first run (when `data/canales.m3u` does not exist yet), or when `--seed-dir <dir>` is passed, also ingest existing `data/*.m3u` files as seed candidates so currently working streams are preserved during migration.
- **Smart probing per channel:**
  - Group matched candidates by `channel.id`, ordering candidates by preliminary score (existing seed & HD-tagged & Latino-tagged candidates first) and capping probes per channel (configurable, e.g. `--max-candidates-per-channel 12`) with early-stop once a fast verified `>= 1080p` Latino HLS stream is found.
- **Final winner ranking per canonical channel (alive candidates only):**
  1. **Latino affinity:** explicit Latino/SV/LatAm markers > neutral Spanish > fallback.
  2. **Resolution tier:** `>= 2160` (4K) > `>= 1080` (FHD) > `>= 720` (HD) > unknown > `< 720` (SD).
  3. **Stream format:** `hls` > `mpegts` (HLS plays natively in browser without ffmpeg normalization).
  4. **Latency:** lower `durationMs` wins.
- **Output ordering:** Channels are emitted in the exact order defined in `live-catalog.json` (grouped cleanly by `group-title`), guaranteeing stable channel ordering week to week.
- **Output entry metadata:** Uses canonical `name`, `group`, `tvg-id` (catalog `id` or candidate `tvgId`), preferred `logo` (catalog `logo` ?? candidate `logo`), and the winning candidate's `url`, `headers`, and `rawVlcOpts`.

### 5.6 Safety Guardrails & Maintenance Report
- Write `data/canales.m3u` atomically (`<output>.<pid>.tmp` → `rename`).
- **Empty & severe-degradation protection *(architect's call)*:**
  - Abort overwrite and exit non-zero if the previous `data/canales.m3u` had alive channels and the new run produces `0` alive channels.
  - Also abort overwrite and exit non-zero if the previous `data/canales.m3u` had `>= 10` channels and the new run retains fewer than **30%** of the previous count (`--min-survival-ratio`, default `0.3`), protecting against partial DNS/network outages during a Sunday cron.
  - Both checks can be bypassed explicitly with `--force` (for intentional major catalog trims or first-time resets).
- Write a summary JSON report to `data/live-maintenance-report.json` (overridable via `--report`) containing:
  - timestamp, duration, playlists discovered/loaded, warnings
  - counts: `catalogTotal`, `foundTotal`, `foundHd`, `foundSd`, `foundUnknownQuality`, `keptFromPrevious`, `replacedDead`, `upgradedToHd`, `missingCount`
  - `missingChannels`: list of `{ id, name, group }` for channels with no alive candidate found this week.

### 5.7 CLI, Build & Dokploy Integration
- **New script:** `scripts/maintain-m3u.ts` + runner `scripts/run-maintain-m3u.cjs`.
- **`package.json`:**
  - Add `"live:maintain": "node scripts/run-maintain-m3u.cjs"`
  - Extend `"build:scripts"` to bundle `scripts/maintain-m3u.ts` → `dist/maintain-m3u.js`.
- **`.docker/Dockerfile`:** Copy `config/` into the `runner` stage so `config/live-catalog.default.json` is always available inside the container.
- **Dokploy configuration (documented for the user):**
  - Environment variables: `LIVE_PLAYLISTS=Principal=./data/canales.m3u` and `GITHUB_TOKEN=<read-only token>`.
  - Scheduled Job: Cron `0 4 * * 0` (every Sunday at 04:00), Command `npm run live:maintain`.

## 6. Left to the Builder

- Exact internal file breakdown under `lib/live-tv/catalog/` (e.g., `schema.ts`, `matcher.ts`, `language-filter.ts`, `quality.ts`, `ranker.ts`, `maintainer.ts`).
- Exact regexes/tokenizers for channel name normalization and word-boundary alias matching (including handling numerals like `ESPN` vs `ESPN 2` and `HBO` vs `HBO 2`).
- Exact list of reliable public Latino/El Salvador M3U URLs in `config/live-catalog.default.json` and the complete initial list of ~60–100 curated channels across the 5 categories.
- Exact default CLI flags (concurrency, timeout, max latency, max candidates per channel, circuit breaker threshold) and progress logging format.
- Full unit test suite under `tests/live-tv/` covering catalog validation, Latino/Spain filtering, alias matching without collisions, HLS master resolution extraction, HD ranking/dedup, seed preservation/replacement, and empty-wipe protection.
