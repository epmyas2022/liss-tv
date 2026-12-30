# Custom Sources ("Mis fuentes") + Shared OK.ru Extractor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a curated per-title/per-episode SQLite custom-sources provider ("Mis fuentes") with a shared `OkRuExtractor`, an on-demand DuckDuckGo OK.ru suggestion helper, Priority #1 playback/alternatives across Web and Smart TV (`/api/v1`), and sequel/es-ES matching hardening.

**Architecture:** Extract OK.ru embed parsing into `strategies/_shared/extractors/okru.extractor.ts`, back durable source URLs (`https://ok.ru/videoembed/<id>`, hoster URLs, or direct `.m3u8`/`.mp4`) in SQLite `custom_sources`, and re-extract fresh streams on every play via `custom:<id>` across `resolveTmdbStream`, `resolveTmdbSources`, `resolveAlternateStream`, and `/api/v1/stream`. Gate management behind PocketBase auth (`verifyPbToken`) + optional `CUSTOM_SOURCES_ADMIN_EMAILS`, and expose an on-demand DuckDuckGo HTML + `ok.ru/videoembed` metadata helper strictly inside the "Mis fuentes" modal.

**Tech Stack:** Next.js App Router, TypeScript (`strict`, zero `any`), SQLite (`better-sqlite3`), Node `node:test`, Cheerio, Tailwind CSS.

**Spec:** `docs/superpowers/specs/2026-12-30-custom-sources-and-okru-design.md`

## Global Constraints

- TypeScript `strict` enabled; zero `any`, zero `@ts-ignore`, zero new npm dependencies.
- Never store short-lived signed CDN URLs (`okcdn.ru/video.m3u8?expires=...`) in SQLite; store the canonical durable URL (`https://ok.ru/videoembed/<id>`) and re-extract fresh streams on playback.
- Never run DuckDuckGo or OK.ru discovery automatically during playback or catalog browsing; only on explicit user button click inside the modal, and never attempt to solve/bypass CAPTCHAs.
- Validate all user-submitted URLs with `validatePublicAddonUrlWithDns` (SSRF guard) before outbound fetches or DB writes.
- All unit tests in `npm test` must mock network calls (zero live HTTP in tests); existing `lacartoons` and extractor tests must remain green.
- Spanish user-facing copy; English code identifiers and Conventional Commit messages.

## Review Focus

1. **Protocol-relative or raw `<iframe>` paste with extra attributes/quotes** (`<iframe width="560" src="//ok.ru/videoembed/9390937999998?nochat=1" ...>`): must extract `https://ok.ru/videoembed/9390937999998` cleanly without breaking on single quotes, double quotes, or `?fromTime=41`.
2. **Stale `custom:<id>` deleted or tampered in `POST /api/v1/stream`**: must return `404` / `400` cleanly from SQLite lookup without trusting any client-supplied URL or falling back to a default driver.
3. **DuckDuckGo rate-limit / CAPTCHA response in `searchOkRuSuggestions`**: must detect the challenge/non-200 response and return a friendly Spanish error message without throwing an unhandled exception or retrying aggressively.
4. **Sequel number matching edge cases (`"Toy Story 2"` vs `"Toy Story 3"`, `"El diario de un chico en apuros"` vs `"El diario de un chico en apuros 2: Las reglas de Rodrick"`, `"2010"` year in title)**: must reject sequel mismatches without rejecting valid titles containing a 4-digit year like `"Blade Runner 2049"`.
5. **Non-admin authenticated user when `CUSTOM_SOURCES_ADMIN_EMAILS` is configured**: must receive `allowed: false` from `canManageCustomSourcesAction` and be rejected on `add`/`remove`/`search` actions while still being able to play already-saved custom sources.

---

### Task 1: Shared `OkRuExtractor` & `lacartoons` Delegation

**Files:**
- Create: `strategies/_shared/extractors/okru.extractor.ts`
- Modify: `strategies/_shared/extractors/index.ts`
- Modify: `strategies/lacartoons/extractors.ts:335-461`
- Modify: `tests/strategies/_shared/hoster-extractors.test.ts` (if extractor count asserted)
- Test: `tests/strategies/_shared/okru-extractor.test.ts`

**Interfaces:**
- Produces in `strategies/_shared/extractors/okru.extractor.ts`:
  - `export const OKRU_REFERER = "https://ok.ru/";`
  - `export interface OkRuVideoMetadata { videoId: string; embedUrl: string; title: string; durationSeconds: number | null; hlsUrls: string[]; mp4Url: string | null; }`
  - `export function normalizeOkRuUrl(rawInput: string): { videoId: string; embedUrl: string } | null`
  - `export function parseOkRuMetadataFromHtml(html: string, videoId?: string, embedUrl?: string): OkRuVideoMetadata | null`
  - `export async function fetchOkRuMetadata(rawUrlOrIframe: string, fetchFn?: typeof fetch): Promise<OkRuVideoMetadata | null>`
  - `export class OkRuExtractor implements HosterExtractor` (priority `15`, `name = "okru"`, `mediaType = "hls"`, `canHandle`, `extract`, `extractCandidates`)
- Re-exported from `strategies/_shared/extractors/index.ts` and registered in `DEFAULT_HOSTER_EXTRACTORS`.

- [ ] **Step 1: Write failing tests in `tests/strategies/_shared/okru-extractor.test.ts`**

Cover:
- `normalizeOkRuUrl` accepts `https://ok.ru/video/4736989530741?fromTime=41`, `//ok.ru/videoembed/9390937999998?nochat=1`, full `<iframe width="560" src="//ok.ru/videoembed/9390937999998?nochat=1"></iframe>`, and `https://m.ok.ru/video/3552498158184`, rejecting non-OK.ru hosts.
- `parseOkRuMetadataFromHtml` parses both stringified and object `flashvars.metadata`, extracting `title`, `durationSeconds`, `hlsUrls`, and best-ranked `mp4Url` while skipping `isDeadCdn`.
- `OkRuExtractor.extractCandidates` returns HLS candidates first and MP4 fallback via mocked `fetchFn`, and `findHosterExtractor("", "https://ok.ru/videoembed/4736989530741")` resolves `OkRuExtractor`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/okru-extractor.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `strategies/_shared/extractors/okru.extractor.ts`, register in `index.ts`, and delegate `strategies/lacartoons/extractors.ts`**

Move OK.ru parsing logic into `okru.extractor.ts` with `normalizeOkRuUrl`, `parseOkRuMetadataFromHtml`, `fetchOkRuMetadata`, and `OkRuExtractor` (`priority = 15`). Register `new OkRuExtractor()` in `DEFAULT_HOSTER_EXTRACTORS` and re-export from `strategies/_shared/extractors/index.ts`. Delegate `parseOkRuCandidatesFromHtml` and `extractOkRuCandidates` in `strategies/lacartoons/extractors.ts` to the shared helpers (preserving exact return types and behavior). Update any extractor count assertion in `tests/strategies/_shared/hoster-extractors.test.ts` / `cinehdplus-extractors.test.ts` if needed.

- [ ] **Step 4: Run extractor and lacartoons tests to verify pass**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/okru-extractor.test.ts tests/strategies/_shared/hoster-extractors.test.ts tests/strategies/_shared/cinehdplus-extractors.test.ts tests/strategies/lacartoons/*.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/extractors/okru.extractor.ts strategies/_shared/extractors/index.ts strategies/lacartoons/extractors.ts tests/strategies/_shared/
git commit -m "feat(extractors): promote OkRuExtractor to shared pool with iframe/url normalization and metadata parsing"
```

---

### Task 2: SQLite `custom_sources` Store

**Files:**
- Create: `services/custom-source.store.ts`
- Test: `tests/services/custom-source.store.test.ts`

**Interfaces:**
- Produces in `services/custom-source.store.ts`:
  - `export interface CustomSourceTarget { mediaType: MediaType; tmdbId: number; season?: number; episode?: number; }`
  - `export interface CustomSourceRecord { id: string; mediaType: MediaType; tmdbId: number; season: number; episode: number; sourceUrl: string; hostName: string; language: string; label: string; videoTitle: string; durationSeconds: number | null; createdBy: string; createdAt: number; }`
  - `export interface UpsertCustomSourceInput { mediaType: MediaType; tmdbId: number; season?: number; episode?: number; sourceUrl: string; hostName: string; language: string; label: string; videoTitle?: string; durationSeconds?: number | null; createdBy?: string; }`
  - `export interface CustomSourceStoreOptions { db?: DatabaseType; now?: number; }`
  - `export function listCustomSources(target: CustomSourceTarget, options?: CustomSourceStoreOptions): CustomSourceRecord[]`
  - `export function getCustomSourceById(id: string, options?: CustomSourceStoreOptions): CustomSourceRecord | null`
  - `export function upsertCustomSource(input: UpsertCustomSourceInput, options?: CustomSourceStoreOptions): CustomSourceRecord`
  - `export function deleteCustomSource(id: string, options?: CustomSourceStoreOptions): boolean`

- [ ] **Step 1: Write failing tests in `tests/services/custom-source.store.test.ts`**

Using an in-memory `better-sqlite3` DB:
- Saves movie source (`season = 0, episode = 0`), lists it by `(movie, 33217)`, fetches it by `id`.
- Upserting the same `(mediaType, tmdbId, season, episode, sourceUrl)` updates `label`/`language`/`videoTitle`/`durationSeconds` without creating duplicate rows.
- Isolates series episodes cleanly: `(serie, 1405, 8, 8)` does not bleed into `(serie, 1405, 8, 9)` or `(movie, 1405)`.
- Deletes by `id` returning `true`, and `false` for unknown `id`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/custom-source.store.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `services/custom-source.store.ts`**

Follow the exact singleton WAL pattern of `services/stremio-addon.store.ts` on `data/movies.db` (`global.__customSourcesDb`), creating `custom_sources` and `idx_custom_sources_target` idempotently. Normalize `season`/`episode` to `0` for movies and positive integers for series; generate deterministic/random `crypto.randomUUID()` IDs on insert while preserving `id` on conflict update.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/custom-source.store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/custom-source.store.ts tests/services/custom-source.store.test.ts
git commit -m "feat(custom-sources): add SQLite store for per-TMDB movie and episode sources"
```

---

### Task 3: Custom Source Validation, Probe & Playback Resolution Service

**Files:**
- Create: `services/custom-source.service.ts`
- Test: `tests/services/custom-source.service.test.ts`

**Interfaces:**
- Consumes: `OkRuExtractor`, `fetchOkRuMetadata`, `normalizeOkRuUrl`, `findHosterExtractor`, `extractHosterCandidateUrls`, `checkHlsManifestHealth`, `checkDirectVideoHealth`, `formatM3u8ProxyUrl`, `formatDirectVideoProxyUrl`, `validatePublicAddonUrlWithDns`, `getCustomSourceById`.
- Produces in `services/custom-source.service.ts`:
  - `export class CustomSourceError extends Error { readonly statusCode: number; }`
  - `export interface ValidatedCustomSource { normalizedUrl: string; hostName: string; mediaType: HosterMediaType; videoTitle: string; durationSeconds: number | null; }`
  - `export interface CustomSourceServiceDeps { fetchFn?: typeof fetch; dnsLookup?: DnsLookupFn; healthChecker?: DetailedStreamHealthChecker; db?: DatabaseType; }`
  - `export function extractInputUrl(rawInput: string): string | null`
  - `export async function validateAndProbeCustomSource(rawInput: string, deps?: CustomSourceServiceDeps): Promise<ValidatedCustomSource>`
  - `export async function resolveCustomSourceStream(sourceId: string, deps?: CustomSourceServiceDeps): Promise<Url>`

- [ ] **Step 1: Write failing tests in `tests/services/custom-source.service.test.ts`**

Cover:
- `extractInputUrl` extracts URL from double-quoted `<iframe src="//ok.ru/videoembed/9390937999998?nochat=1">`, single-quoted `<iframe src='https://ok.ru/video/4736989530741'>`, protocol-relative `//ok.ru/video/123`, and plain URLs.
- `validateAndProbeCustomSource` canonicalizes OK.ru URL to `https://ok.ru/videoembed/4736989530741`, returns `hostName: "OK.ru"`, `videoTitle`, `durationSeconds`, and rejects dead/unhealthy streams with `CustomSourceError(422)`.
- Blocks SSRF inputs (`http://127.0.0.1:8090/a.m3u8`, `http://169.254.169.254/latest`, `file:///etc/passwd`) with `CustomSourceError(400)` without calling `fetchFn`.
- Supports direct `.m3u8` and `.mp4` URLs (`hostName: "Directo"`).
- `resolveCustomSourceStream` loads record from SQLite by `id`, re-extracts a fresh `okcdn.ru` HLS URL wrapped in `/api/video/m3u8?...&referer=https%3A%2F%2Fok.ru%2F`, and throws `CustomSourceError(404)` for unknown/deleted `id`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/custom-source.service.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `services/custom-source.service.ts`**

Implement `extractInputUrl`, SSRF validation via `validatePublicAddonUrlWithDns`, hoster classification (`OK.ru` → `findHosterExtractor` → direct `.m3u8`/`.mp4`/`.webm`), health probe before save, and fresh extraction on playback returning proxied `Url` (`directSegments: false` with proper `referer`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/custom-source.service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/custom-source.service.ts tests/services/custom-source.service.test.ts
git commit -m "feat(custom-sources): add URL/iframe normalization, SSRF probe validation, and fresh stream resolution"
```

---

### Task 4: On-Demand DuckDuckGo OK.ru Suggestion Helper

**Files:**
- Create: `services/okru-search.service.ts`
- Test: `tests/services/okru-search.service.test.ts`

**Interfaces:**
- Consumes: `fetchOkRuMetadata` from `strategies/_shared/extractors/okru.extractor.ts`.
- Produces in `services/okru-search.service.ts`:
  - `export interface OkRuSuggestion { videoId: string; embedUrl: string; title: string; durationSeconds: number | null; hasHls: boolean; }`
  - `export interface SearchOkRuInput { title: string; year?: string; mediaType: MediaType; runtimeMinutes?: number; season?: number; episode?: number; }`
  - `export interface SearchOkRuResult { suggestions: OkRuSuggestion[]; warning?: string; }`
  - `export async function searchOkRuSuggestions(input: SearchOkRuInput, deps?: { fetchFn?: typeof fetch }): Promise<SearchOkRuResult>`

- [ ] **Step 1: Write failing tests in `tests/services/okru-search.service.test.ts`**

Cover:
- Extracts unique `ok.ru/video/<id>` IDs from mocked DuckDuckGo HTML (both plain and URL-encoded `ok.ru%2Fvideo%2F...`), probes `ok.ru/videoembed/<id>` metadata in parallel, filters out embeds without HLS/MP4, and ranks the 93-min 2010 match above a 3-min trailer and a 100-min sequel when `runtimeMinutes: 94, year: "2010"`.
- Returns `{ suggestions: [], warning: "..." }` cleanly when DuckDuckGo responds with CAPTCHA / `anomaly` / HTTP 429/403 (never throws, never attempts bypass).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/okru-search.service.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `services/okru-search.service.ts`**

Build query (`site:ok.ru/video <title> <year?> <SxxExx?> latino`, fallback without `latino` only when first query succeeds with 0 IDs), cap at 6 unique IDs, probe `fetchOkRuMetadata` in parallel with `Promise.allSettled`, rank by duration proximity to `runtimeMinutes` (penalizing `< 45 min` for movies / `< 12 min` for series) + year/title match, and gracefully return a Spanish `warning` on rate-limit/CAPTCHA.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/okru-search.service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/okru-search.service.ts tests/services/okru-search.service.test.ts
git commit -m "feat(custom-sources): add on-demand DuckDuckGo OK.ru suggestion helper with duration ranking"
```

---

### Task 5: Priority #1 Resolver & `/api/v1` Integration + Sequel & `es-ES` Matching Hardening

**Files:**
- Modify: `services/cross-provider.service.ts`
- Modify: `services/tmdb.service.ts`
- Modify: `services/tmdb-source-resolver.service.ts`
- Modify: `services/v1-catalog.service.ts`
- Test: `tests/services/cross-provider.service.test.ts`
- Test: `tests/services/tmdb.service.test.ts`
- Test: `tests/services/tmdb-source-resolver.test.ts`
- Test: `tests/api/v1-routes.test.ts`

**Interfaces:**
- Consumes: `listCustomSources` (`services/custom-source.store.ts`), `resolveCustomSourceStream` & `CustomSourceError` (`services/custom-source.service.ts`).
- Extends `TmdbResolverDeps` with optional `listCustomSources?: (target: CustomSourceTarget) => CustomSourceRecord[]` and `resolveCustomSource?: (sourceId: string) => Promise<Url>`.

- [ ] **Step 1: Write failing tests across the 4 test files**

1. `tests/services/cross-provider.service.test.ts`:
   - `scoreTitleMatch("El diario de un chico en apuros", "El diario de un chico en apuros 2: Las reglas de Rodrick") === 0`.
   - `scoreTitleMatch("Toy Story 2", "Toy Story 3") === 0`.
   - `scoreTitleMatch("Blade Runner 2049", "Blade Runner 2049") === 1` (4-digit years are NOT treated as sequel numbers).
   - `resolveAlternateStream({ provider: "custom:src-1", link: "https://ok.ru/videoembed/4736989530741" })` delegates to custom source resolver.
2. `tests/services/tmdb.service.test.ts`:
   - `extractAlternativeTitles` returns both `en-US` and `es-ES` distinct translation titles (e.g., `["Diary of a Wimpy Kid", "El diario de Greg"]` or `["El diario de Greg"]` when `original_title` already covers English).
3. `tests/services/tmdb-source-resolver.test.ts`:
   - `resolveTmdbStream` tries saved custom sources **before** local scrapers and Stremio addons, returning custom source stream immediately without calling local `getUrl`.
   - `resolveTmdbSources` prepends `custom:<id>` alternatives at index 0 with poster image and does NOT persist them into the 24h `tmdb_source_matches` cache.
4. `tests/api/v1-routes.test.ts`:
   - `POST /api/v1/stream` resolves `provider: "custom:<id>"` from SQLite and returns `404 NOT_FOUND` for unknown/deleted `custom:missing-id`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `node --import ./tests/register.mjs --test tests/services/cross-provider.service.test.ts tests/services/tmdb.service.test.ts tests/services/tmdb-source-resolver.test.ts tests/api/v1-routes.test.ts`
Expected: FAIL on the newly added assertions.

- [ ] **Step 3: Implement the 4 service changes**

- `services/cross-provider.service.ts`:
  - Add sequel-number extraction helper (standalone `2..9` or Roman `II..IX`, ignoring 4-digit years `1900..2099`) in `scoreTitleMatch`: return `0` if sequel numbers disagree (including none vs `2`). Also reject colon-appended candidate subtitles when query has no colon and `precision < 0.65`.
  - In `resolveAlternateStream`, handle `input.provider.startsWith("custom:")` by resolving `resolveCustomSourceStream(sourceId)` (injectable via `CrossProviderDeps.resolveCustomSource`).
- `services/tmdb.service.ts`:
  - Extend `extractAlternativeTitles` to gather distinct titles from both `en` (preferring `US`) and `es` (`ES`), deduplicated against `primaryTitle` and `originalTitle`, capped to 2 entries.
- `services/tmdb-source-resolver.service.ts`:
  - In `resolveTmdbStream`, attempt `listCustomSources(...)` first before `highConfidence` scrapers.
  - In `resolveTmdbSources` and `resolveAlternateProvidersForAction`, prepend mapped `custom:<id>` alternatives (`providerName: "Mi fuente · " + hostName`, `title: label`, `image: resolvedPoster`) without writing them into `tmdb_source_matches`.
- `services/v1-catalog.service.ts`:
  - In `getStreamPayload`, handle `explicitProviderHint?.startsWith("custom:")` via `resolveCustomSourceStream(sourceId)`, mapping `CustomSourceError(404)` to `V1ApiError(404, "NOT_FOUND", ...)` and other errors to `422 STREAM_UNAVAILABLE`.

- [ ] **Step 4: Run targeted tests + matching test suite to verify pass**

Run: `node --import ./tests/register.mjs --test tests/services/cross-provider.service.test.ts tests/services/cross-provider-matching.test.ts tests/services/tmdb.service.test.ts tests/services/tmdb-source-resolver.test.ts tests/api/v1-routes.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add services/cross-provider.service.ts services/tmdb.service.ts services/tmdb-source-resolver.service.ts services/v1-catalog.service.ts tests/services/ tests/api/v1-routes.test.ts
git commit -m "feat(custom-sources): prioritize custom sources in TMDB/v1 playback and harden sequel/es-ES matching"
```

---

### Task 6: Authenticated Custom Sources Manager & Server Actions

**Files:**
- Create: `services/custom-source.manager.ts`
- Create: `app/actions/custom-sources.ts`
- Test: `tests/services/custom-sources-actions.test.ts`

**Interfaces:**
- Consumes: `verifyPbToken`, `extractPbToken`, `listCustomSources`, `upsertCustomSource`, `deleteCustomSource`, `validateAndProbeCustomSource`, `searchOkRuSuggestions`.
- Produces in `services/custom-source.manager.ts`:
  - `export function isCustomSourceAdminEmail(email: string | undefined, adminEmailsEnv?: string): boolean`
  - `export async function canManageCustomSources(token: string | null, deps?: CustomSourceManagerDeps): Promise<{ allowed: boolean; email?: string }>`
  - `export async function listCustomSourcesForManager(token: string | null, target: CustomSourceTarget, deps?: CustomSourceManagerDeps): Promise<{ sources: CustomSourceRecord[] } | { error: string }>`
  - `export async function addCustomSourceForManager(token: string | null, input: AddCustomSourceManagerInput, deps?: CustomSourceManagerDeps): Promise<{ source: CustomSourceRecord } | { error: string }>`
  - `export async function removeCustomSourceForManager(token: string | null, id: string, deps?: CustomSourceManagerDeps): Promise<{ deleted: boolean } | { error: string }>`
  - `export async function searchOkRuForManager(token: string | null, input: SearchOkRuInput, deps?: CustomSourceManagerDeps): Promise<SearchOkRuResult | { error: string }>`
- Produces in `app/actions/custom-sources.ts` (`"use server"`):
  - `canManageCustomSourcesAction`, `listCustomSourcesAction`, `addCustomSourceAction`, `removeCustomSourceAction`, `searchOkRuSuggestionsAction`.

- [ ] **Step 1: Write failing tests in `tests/services/custom-sources-actions.test.ts`**

Cover:
- Unauthenticated token (`null` / invalid) returns `allowed: false` and `{ error: ... }` on `add`, `remove`, `search`.
- When `CUSTOM_SOURCES_ADMIN_EMAILS="admin@liss.tv"`, `user@liss.tv` gets `allowed: false` and is blocked from mutating/searching, while `ADMIN@liss.tv` (case-insensitive) succeeds.
- When `CUSTOM_SOURCES_ADMIN_EMAILS` is unset/empty, any valid authenticated PocketBase user is allowed.
- Full `addCustomSourceForManager` → `listCustomSourcesForManager` → `removeCustomSourceForManager` round-trip with mocked `validateAndProbeCustomSource` and in-memory SQLite.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/custom-sources-actions.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `services/custom-source.manager.ts` and `app/actions/custom-sources.ts`**

Follow the exact cookie-reading + `verifyPbToken` pattern of `app/actions/stremio-addons.ts`. Validate `tmdbId`, `season`/`episode` (required positive ints for `serie`), and default `label` cleanly to `${hostName} · ${language}` when omitted.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/custom-sources-actions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/custom-source.manager.ts app/actions/custom-sources.ts tests/services/custom-sources-actions.test.ts
git commit -m "feat(custom-sources): add authenticated manager and Next.js server actions with admin email gating"
```

---

### Task 7: Web UI Modal ("Mis fuentes") in Detail & Player + Full Verification

**Files:**
- Create: `components/ui/CustomSourcesModal.tsx`
- Create: `components/ui/CustomSourcesButton.tsx`
- Modify: `components/detail/HeroBackdrop.tsx`
- Modify: `components/PlayerView.tsx`
- Modify: `components/ui/AlternateProvidersPanel.tsx` (optional `onOpenCustomSources` slot button in inline/overlay headers)

**Interfaces:**
- Consumes: `canManageCustomSourcesAction`, `listCustomSourcesAction`, `addCustomSourceAction`, `removeCustomSourceAction`, `searchOkRuSuggestionsAction`.
- `CustomSourcesModalProps`: `{ open: boolean; onClose: () => void; mediaType: MediaType; tmdbId: number; title: string; year?: string; runtimeMinutes?: number; initialSeason?: number; initialEpisode?: number; onChanged?: () => void; }`.

- [ ] **Step 1: Implement `components/ui/CustomSourcesModal.tsx` and `components/ui/CustomSourcesButton.tsx`**

Build dark-glass modal (`#131519`, `#e50914` accent, `Escape` to close, mobile-safe scroll):
- For series, compact `Temporada` / `Episodio` numeric inputs at top (re-fetches `listCustomSourcesAction` on change).
- Single paste input (`placeholder="Pega enlace de OK.ru, <iframe>, Vidara, VOE o .m3u8..."`), 4 language pills (`Latino`, `Español`, `Sub`, `Original`), and **"Probar y guardar"** submit button with spinner + green feedback showing detected video title and duration in minutes.
- On-demand **"🔍 Buscar en OK.ru"** button calling `searchOkRuSuggestionsAction`: displays top candidates with duration badge (`93 min`), title, and **`+ Usar`** button that fills the input and saves immediately (or lets user confirm). Shows friendly warning banner if DuckDuckGo rate-limits.
- Saved custom sources list (`hostName`, `label`, `duration`, truncated URL, and **Eliminar** button).
- `CustomSourcesButton` checks `canManageCustomSourcesAction()` once on mount and renders nothing when `!allowed`.

- [ ] **Step 2: Mount in `components/detail/HeroBackdrop.tsx`, `components/ui/AlternateProvidersPanel.tsx`, and `components/PlayerView.tsx`**

- `HeroBackdrop.tsx`: extract `tmdbId` from `context?.tmdbId` or `link` (`tmdb--(\d+)`), parse `runtimeMinutes` from `duration` (`"94 min"` → `94`), render `<CustomSourcesButton ... />` next to `FavoriteButton`.
- `AlternateProvidersPanel.tsx` & `PlayerView.tsx`: add optional `onOpenCustomSources?: () => void` button (**"+ Agregar fuente"**) in the inline error header and overlay drawer header when `tmdbId` is present and user is allowed; on save (`onChanged`), refresh alternatives (`loadAlternativesForPreview(moviePreview, true)`).

- [ ] **Step 3: Run type-check, lint on all touched files, and full test suite**

Run: `npx tsc --noEmit; npx eslint strategies/_shared/extractors/okru.extractor.ts strategies/_shared/extractors/index.ts strategies/lacartoons/extractors.ts services/custom-source.store.ts services/custom-source.service.ts services/okru-search.service.ts services/custom-source.manager.ts services/cross-provider.service.ts services/tmdb.service.ts services/tmdb-source-resolver.service.ts services/v1-catalog.service.ts app/actions/custom-sources.ts components/ui/CustomSourcesModal.tsx components/ui/CustomSourcesButton.tsx components/detail/HeroBackdrop.tsx components/ui/AlternateProvidersPanel.tsx components/PlayerView.tsx; npm test`
Expected: `tsc` exit 0, `eslint` 0 errors, full `npm test` 100% PASS.

- [ ] **Step 4: Commit**

```bash
git add components/ui/CustomSourcesModal.tsx components/ui/CustomSourcesButton.tsx components/detail/HeroBackdrop.tsx components/ui/AlternateProvidersPanel.tsx components/PlayerView.tsx
git commit -m "feat(ui): add Mis fuentes modal with URL/iframe paste and on-demand OK.ru search in detail and player"
```
