# Shared Extractors & Stremio HTTP Addons Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rescue playable streams in existing providers (`gnula`, `peliplayhd`, and shared hosters like `vidara.to` for `Dexter 8x08`) and add a free, plug-and-play `stremio-addon-sdk` HTTP stream consumer with SSRF-safe management UI in `/profile`.

**Architecture:** Expand `DEFAULT_HOSTER_EXTRACTORS` with the four already-implemented clean extractors (`Vidara`, `Fastream`, `Dropload`, `Supervideo`) and wire shared-extractor fallbacks into `gnula` and `peliplayhd`. Build a SQLite + env-backed `stremio-addon.store.ts` and standard Stremio HTTP client `stremio-addon.service.ts` (`manifest.json` + `/stream/{type}/{imdbId}[:S:E].json`), integrate it into `resolveTmdbStream` / `resolveTmdbSources` / `resolveAlternateStream`, and expose a guided management card in `/profile`.

**Tech Stack:** Next.js App Router, TypeScript (`strict`), Node native test runner (`node --import ./tests/register.mjs --test`), SQLite (`better-sqlite3`), PocketBase cookie auth (`verifyPbToken`).

**Spec:** `docs/superpowers/specs/2026-12-29-stremio-addons-and-shared-extractors-design.md`

## Global Constraints

- Follow `AGENTS.md`: TypeScript `strict` with zero `any` and zero `@ts-ignore`; Strategy pattern untouched (provider logic stays in `strategies/<provider>/`).
- Do NOT modify `strategies/types.ts` or `types/movie.ts` interfaces.
- Zero FlareSolverr, zero CAPTCHA/Turnstile/Altcha/Cloudflare-challenge bypassing, zero P2P/torrent downloading (`infoHash`-only streams must be ignored).
- No new npm dependencies.
- All unit tests use mocked `fetch` / mocked extractors / in-memory SQLite; no live network requests in `npm test`.
- UI-submitted Stremio addon URLs must enforce public `https://` SSRF validation; `http://` / internal Docker hosts are only allowed via server env `STREMIO_ADDON_URLS`.
- Run `npx tsc --noEmit`, targeted tests, `eslint` on touched files, and full `npm test` before closing.

## Review Focus

1. **`gnula` fallback when `vdResolve` returns `aviso.mp4`, fails, or is absent while `vidara.to` direct extractor works (`Dexter 8x08`):** `gnula` must fall back to `DEFAULT_HOSTER_EXTRACTORS` and return a healthy proxied stream with the hoster's origin as `referer` (pinned in Task 1).
2. **SSRF attempts via `/profile` addon URL input:** `http://`, `localhost`, `127.0.0.1`, `10.0.0.1`, `172.16.0.1`, `192.168.1.1`, `169.254.169.254`, `[::1]`, `.local`, and URLs with embedded credentials (`user:pass@`) must all be rejected by `validatePublicAddonUrl` (pinned in Task 2).
3. **Deprecated, P2P-only, or stalling Stremio addons:** `infoHash`-only entries, `externalUrl`-only notices (like WebStreamr deprecation), non-HTTP URLs, and slow/throwing addons must be safely filtered/isolated without breaking valid addons (pinned in Task 3).
4. **Series `resolveTmdbSources` called without `season`/`episode`:** Stremio `/stream/series/{imdbId}:{S}:{E}.json` must NOT be queried when `type === "serie"` and either `season` or `episode` is missing (pinned in Task 4).
5. **Unauthenticated mutations on Stremio addon actions:** `addStremioAddonAction`, `toggleStremioAddonAction`, and `removeStremioAddonAction` must reject unauthenticated requests before touching SQLite (pinned in Task 5).

---

### Task 1: Unify `DEFAULT_HOSTER_EXTRACTORS` and Wire Fallbacks in `gnula` & `peliplayhd`

**Files:**
- Modify: `strategies/_shared/extractors/index.ts:67-73`
- Modify: `strategies/gnula/get-url.operation.ts:185-456`
- Modify: `strategies/peliplayhd/get-url.operation.ts:1-146`
- Test: `tests/strategies/gnula/get-url.test.ts`
- Test: `tests/strategies/peliplayhd/peliplayhd.test.ts`

**Interfaces:**
- Consumes: `VidaraExtractor`, `FastreamExtractor`, `DroploadExtractor`, `SupervideoExtractor`, `findHosterExtractor`, `extractHosterCandidateUrls`, `checkHlsManifestHealth`, `checkDirectVideoHealth`, `formatM3u8ProxyUrl`, `formatDirectVideoProxyUrl`
- Produces:
  - Expanded `DEFAULT_HOSTER_EXTRACTORS` including `VidaraExtractor` (first, priority `-1`), `FastreamExtractor`, `DroploadExtractor`, `SupervideoExtractor` alongside existing extractors
  - Backwards-compatible `Gnula GetUrl(fetchFn?, deps?: { extractors?: readonly HosterExtractor[]; healthChecker?: DetailedStreamHealthChecker; rawFetchFn?: typeof fetch })`
  - Backwards-compatible `Peliplayhd GetUrl(deps?: { fetchFn?: typeof fetch; extractor?: FastreamExtractor; extractors?: readonly HosterExtractor[]; healthChecker?: DetailedStreamHealthChecker })`

- [ ] **Step 1: Write the failing tests**

1. In `tests/strategies/gnula/get-url.test.ts`: add a test simulating `Dexter 8x08` where `gnula` page has `_gnrdPid`/`_gnrdTok` (no working `vdResolve` or `vdResolve` returns `aviso.mp4`), player payload returns `https://vidara.to/e/tkQiYbs6NNstL`, and `GetUrl` falls back to `DEFAULT_HOSTER_EXTRACTORS` (`VidaraExtractor`), returning a healthy `/api/video/m3u8?url=...&referer=https%3A%2F%2Fvidara.to%2F` stream (Review Focus #1).
2. In `tests/strategies/peliplayhd/peliplayhd.test.ts`: add a test where a `trembed` wrapper returns a non-fastream embed (`https://vidara.to/e/abc123`), and `Peliplayhd GetUrl` resolves it via `DEFAULT_HOSTER_EXTRACTORS` instead of discarding it; also assert `DEFAULT_HOSTER_EXTRACTORS` matches `vidara`, `fastream`, `dropload`, and `supervideo`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import ./tests/register.mjs --test tests/strategies/gnula/get-url.test.ts tests/strategies/peliplayhd/peliplayhd.test.ts`
Expected: FAIL (`gnula` throws `No playable stream found`, `peliplayhd` throws `Could not extract any playable HLS stream`).

- [ ] **Step 3: Register extractors and wire fallbacks**

1. In `strategies/_shared/extractors/index.ts`: add `new VidaraExtractor()`, `new FastreamExtractor()`, `new DroploadExtractor()`, and `new SupervideoExtractor()` to `DEFAULT_HOSTER_EXTRACTORS` (ordered by priority, `VidaraExtractor` first).
2. In `strategies/gnula/get-url.operation.ts`:
   - Keep `constructor(fetchFn: typeof gnulaFetch = gnulaFetch, deps?: GnulaGetUrlDeps)` backwards compatible.
   - Track resolved entries as `{ url: string; referer: string; mediaType: HosterMediaType; directSegments: boolean }`.
   - Inside the server loop, if none of the gnula-specific resolvers (`vdResolve`, `sfResolve`, `ttResolve`) produced a stream for `server.src`, call `findHosterExtractor(server.title, server.src, this.extractors)` → `extractHosterCandidateUrls(extractor, server.src, { referer: embedOrigin, fetchFn: this.rawFetchFn })` → health check (`checkHlsManifestHealth` or `checkDirectVideoHealth`), pushing healthy (or transient fallback if none healthy) streams with `referer: health.effectiveReferer || embedOrigin` and `directSegments: false` (formatted with `formatM3u8ProxyUrl` / `formatDirectVideoProxyUrl`).
3. In `strategies/peliplayhd/get-url.operation.ts`:
   - Support `extractors?: readonly HosterExtractor[]` (defaulting to `deps.extractor ? [deps.extractor] : DEFAULT_HOSTER_EXTRACTORS`) and optional `healthChecker` in `PeliplayhdGetUrlDeps`.
   - For each `trembed` iframe `embedUrl`, look up `findHosterExtractor("", embedUrl, this.extractors)`, extract candidates via `extractHosterCandidateUrls`, check health according to `extractor.mediaType`, and return `formatDirectVideoProxyUrl` for `"mp4"` or `formatM3u8ProxyUrl` for `"hls"`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/strategies/gnula/get-url.test.ts tests/strategies/peliplayhd/peliplayhd.test.ts tests/strategies/poseidonhd/poseidonhd.test.ts`
Expected: PASS (all gnula, peliplayhd, and poseidonhd tests pass).

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/extractors/index.ts strategies/gnula/get-url.operation.ts strategies/peliplayhd/get-url.operation.ts tests/strategies/gnula/get-url.test.ts tests/strategies/peliplayhd/peliplayhd.test.ts
git commit -m "feat(extractors): register vidara/fastream/dropload/supervideo in default pool and add gnula/peliplayhd fallback"
```

---

### Task 2: Create Stremio Addons SQLite Store & SSRF Validator

**Files:**
- Create: `services/stremio-addon.store.ts`
- Test: `tests/services/stremio-addon.store.test.ts`

**Interfaces:**
- Consumes: `better-sqlite3` (`data/movies.db` by default, injectable `{ db }` for tests)
- Produces:
  - `StremioAddonRecord` (`id`, `name`, `description`, `manifestUrl`, `baseUrl`, `types: string[]`, `enabled: boolean`, `source: "db" | "env"`, `createdAt: number`)
  - `normalizeAddonUrls(rawUrl: string): { manifestUrl: string; baseUrl: string }`
  - `validatePublicAddonUrl(rawUrl: string): { ok: true; manifestUrl: string; baseUrl: string } | { ok: false; error: string }`
  - `listStoredStremioAddons(options?: { db?: DatabaseType }): StremioAddonRecord[]`
  - `upsertStremioAddon(record: Omit<StremioAddonRecord, "source" | "createdAt"> & { createdAt?: number }, options?: { db?: DatabaseType }): StremioAddonRecord`
  - `setStremioAddonEnabled(id: string, enabled: boolean, options?: { db?: DatabaseType }): boolean`
  - `deleteStremioAddon(id: string, options?: { db?: DatabaseType }): boolean`
  - `getEffectiveStremioAddons(options?: { db?: DatabaseType; envUrls?: string }): StremioAddonRecord[]`

- [ ] **Step 1: Write the failing tests**

Create `tests/services/stremio-addon.store.test.ts` testing:
1. `normalizeAddonUrls` handles trailing slash, bare base URL, and explicit `/manifest.json`.
2. Review Focus #2: `validatePublicAddonUrl` accepts `https://addon.example.com/es/manifest.json` and rejects `http://addon.example.com/manifest.json`, `https://localhost:7000/manifest.json`, `https://127.0.0.1/manifest.json`, `https://10.0.0.5/manifest.json`, `https://172.16.0.5/manifest.json`, `https://192.168.1.10/manifest.json`, `https://169.254.169.254/latest`, `https://[::1]/manifest.json`, `https://service.local/manifest.json`, and `https://user:pass@addon.example.com/manifest.json`.
3. CRUD lifecycle in `:memory:` SQLite (`upsertStremioAddon`, `listStoredStremioAddons`, `setStremioAddonEnabled`, `deleteStremioAddon`).
4. `getEffectiveStremioAddons` merges enabled DB records with comma-separated `envUrls` (allowing `http://nuvio:7000/manifest.json` from env) and deduplicates by `baseUrl`, excluding disabled DB addons.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/stremio-addon.store.test.ts`
Expected: FAIL (`ERR_MODULE_NOT_FOUND` for `services/stremio-addon.store.ts`).

- [ ] **Step 3: Implement `services/stremio-addon.store.ts`**

Implement schema bootstrap (`stremio_addons` table in `data/movies.db` with `global.__stremioAddonsDb` singleton matching `tmdb-source-cache.store.ts`), `normalizeAddonUrls`, `validatePublicAddonUrl` (checking `https:`, empty username/password, and blocking loopback/private/link-local IPv4/IPv6 and `.local`/`.internal`/`localhost` hostnames), CRUD functions, and `getEffectiveStremioAddons`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/stremio-addon.store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/stremio-addon.store.ts tests/services/stremio-addon.store.test.ts
git commit -m "feat(stremio): add SQLite addon store with SSRF public URL validation"
```

---

### Task 3: Create Stremio HTTP Protocol Client (`services/stremio-addon.service.ts`)

**Files:**
- Create: `services/stremio-addon.service.ts`
- Test: `tests/services/stremio-addon.service.test.ts`

**Interfaces:**
- Consumes: `StremioAddonRecord`, `getEffectiveStremioAddons`, `normalizeAddonUrls` (from Task 2); `checkHlsManifestHealth`, `checkDirectVideoHealth`, `formatM3u8ProxyUrl`, `formatDirectVideoProxyUrl` (from `strategies/_shared/extractors/index.ts`)
- Produces:
  - `StremioAddonError`
  - `StremioAddonManifestSummary` (`id`, `name`, `description`, `manifestUrl`, `baseUrl`, `types: string[]`)
  - `StremioResolvedStreamCandidate` (`addonId`, `addonName`, `url`, `label`, `languageScore`, `qualityScore`, `totalScore`, `mediaType: "hls" | "mp4"`, `referer?: string`, `headers: Record<string, string>`)
  - `fetchAndValidateAddonManifest(rawUrl: string, deps?: StremioClientDeps): Promise<StremioAddonManifestSummary>`
  - `queryStremioAddonStreams(target: StremioStreamQuery, deps?: StremioClientDeps): Promise<StremioResolvedStreamCandidate[]>`
  - `toProxiedStremioUrl(candidate: Pick<StremioResolvedStreamCandidate, "url" | "mediaType" | "referer" | "headers">): Url`
  - `resolvePlayableStremioStream(target: StremioStreamQuery, deps?: StremioClientDeps): Promise<Url | null>`

- [ ] **Step 1: Write the failing tests**

Create `tests/services/stremio-addon.service.test.ts` testing:
1. `fetchAndValidateAddonManifest` validates a standard Stremio `manifest.json` (both string `"stream"` and object `{ name: "stream" }` resource formats) and throws `StremioAddonError` when `"stream"` resource is missing or HTTP fails.
2. `queryStremioAddonStreams` hits `/stream/movie/tt0113497.json` for movies and `/stream/series/tt0773262%3A8%3A8.json` (or `tt0773262:8:8.json`) for series, ranks Latino 1080p above English 4K and Spanish 720p, and extracts `behaviorHints.proxyHeaders.request.Referer`.
3. Review Focus #3: filters out `infoHash`-only P2P streams, `externalUrl`-only deprecation notices, non-HTTP schemes (`magnet:`, `ftp:`), and isolates a timing-out or throwing addon so healthy addons still return streams.
4. `resolvePlayableStremioStream` verifies stream health (skipping a dead first stream and returning a healthy second stream wrapped in `/api/video/m3u8` for `.m3u8` or `/api/video` for `.mp4` with `referer` preserved).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/stremio-addon.service.test.ts`
Expected: FAIL (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implement `services/stremio-addon.service.ts`**

Implement `StremioAddonError`, `fetchAndValidateAddonManifest`, `queryStremioAddonStreams` (parallel `Promise.allSettled` with `5_000 ms` per-addon timeout, filtering HTTP-only streams, scoring Latino `+40` / Español `+30` / Sub `+15` and 4K `+12` / 1080p `+10` / 720p `+6` / SD `+2`, building clean human-readable labels like `"1080p · Latino"`), `toProxiedStremioUrl`, and `resolvePlayableStremioStream` (checking health and returning primary + optional fallback `Url`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/stremio-addon.service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/stremio-addon.service.ts tests/services/stremio-addon.service.test.ts
git commit -m "feat(stremio): add HTTP stream protocol client with language/quality ranking and health checks"
```

---

### Task 4: Integrate Stremio Addons into TMDB Resolver and Alternate Sources

**Files:**
- Modify: `services/cross-provider.service.ts` (`resolveAlternateStream` support for `"stremio:"` provider IDs)
- Modify: `services/tmdb-source-resolver.service.ts` (`resolveTmdbSources` + `resolveTmdbStream` Stremio integration)
- Modify: `app/actions/movie.ts` (forward `season` and `episode` in `findAlternateProvidersAction`)
- Test: `tests/services/tmdb-source-resolver.test.ts`

**Interfaces:**
- Consumes: `queryStremioAddonStreams`, `resolvePlayableStremioStream`, `toProxiedStremioUrl` (from Task 3)
- Produces:
  - `ResolveTmdbSourcesTarget.season?: number`, `ResolveTmdbSourcesTarget.episode?: number`
  - `TmdbResolverDeps.stremio?: StremioClientDeps` (and injectable `queryStremioStreams` / `resolveStremioStream` for unit testing)
  - `AlternateProviderMatch` entries with `provider: "stremio:<addonId>"`, `confidence: "high"`, `matchReason: "imdb_id"`, and `context: { provider, stremioUrl, stremioHeaders, stremioReferer, mediaType }`

- [ ] **Step 1: Write the failing tests**

Add tests in `tests/services/tmdb-source-resolver.test.ts`:
1. `resolveTmdbStream` falls back automatically to `resolvePlayableStremioStream` when all local providers fail or return no high-confidence source (using TMDB `imdbId`, `season`, `episode`).
2. `resolveTmdbSources` appends Stremio addon HTTP streams (capped at 3 per addon) for movies and for series when `season` & `episode` are provided — without persisting ephemeral Stremio URLs into the 24 h `tmdb_source_matches` cache.
3. Review Focus #4: `resolveTmdbSources` for `type: "serie"` WITHOUT `season`/`episode` does NOT query Stremio addons.
4. `resolveAlternateStream` handles `provider: "stremio:nuvio"` directly using `detailContext.stremioUrl` + `detailContext.stremioReferer` without touching `DriverRegistry`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/tmdb-source-resolver.test.ts`
Expected: FAIL on the 4 new Stremio integration tests.

- [ ] **Step 3: Wire Stremio resolution into `cross-provider.service.ts`, `tmdb-source-resolver.service.ts`, and `app/actions/movie.ts`**

1. In `services/cross-provider.service.ts` (`resolveAlternateStream`): at top, if `input.provider.startsWith("stremio:")`, read `stremioUrl` from `input.detailContext?.stremioUrl ?? input.params?.stremioUrl ?? input.link` and return `toProxiedStremioUrl(...)` (throwing a clean Error if missing/non-HTTP).
2. In `services/tmdb-source-resolver.service.ts`:
   - In `resolveTmdbSources`: keep SQLite `tmdb_source_matches` caching strictly for local provider matches (so ephemeral Stremio tokens are never cached for 24 h). After obtaining local `sorted` matches (from cache or fresh search), if `target.imdbId` is present and `(target.type === "movie" || (target.season !== undefined && target.episode !== undefined))`, query Stremio addons (using `deps.queryStremioStreams ?? queryStremioAddonStreams`), cap at 3 per addon, and append them as `AlternateProviderMatch` items (`confidence: "high"`, `matchReason: "imdb_id"`).
   - In `resolveTmdbStream`: if `preferredProvider?.startsWith("stremio:")`, delegate directly to `resolveAlternateStream` (forwarding `detailContext`/`params` if passed or `preferredLink` as URL). Otherwise try local `highConfidence` sources first; if none exist or all fail and `detail.context?.imdbId` exists, call `resolveStremioStream({ type: input.type, imdbId, season: input.season, episode: input.episode })` and return if playable before throwing `TmdbNoPlayableSourceError`.
3. In `app/actions/movie.ts` (`findAlternateProvidersAction`): parse optional positive ints `season` and `episode` from `input` and pass them into `resolveTmdbSources`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/tmdb-source-resolver.test.ts tests/services/cross-provider.service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/cross-provider.service.ts services/tmdb-source-resolver.service.ts app/actions/movie.ts tests/services/tmdb-source-resolver.test.ts
git commit -m "feat(tmdb-resolver): integrate Stremio HTTP addons as automatic fallback and alternate sources"
```

---

### Task 5: Add Authenticated Stremio Addons Actions & Guided `/profile` Card

**Files:**
- Create: `services/stremio-addon.manager.ts`
- Create: `app/actions/stremio-addons.ts`
- Create: `components/ui/StremioAddonsCard.tsx`
- Modify: `components/ui/ProfileView.tsx`
- Test: `tests/services/stremio-addons-actions.test.ts`

**Interfaces:**
- Consumes: `validatePublicAddonUrl`, `listStoredStremioAddons`, `upsertStremioAddon`, `setStremioAddonEnabled`, `deleteStremioAddon`, `getEffectiveStremioAddons` (Task 2); `fetchAndValidateAddonManifest` (Task 3); `verifyPbToken` (from `services/v1-auth.service.ts`)
- Produces:
  - Testable core handlers in `services/stremio-addon.manager.ts`: `addStremioAddonCore`, `toggleStremioAddonCore`, `removeStremioAddonCore`, `listStremioAddonsCore` (keeps `"use server"` file free of non-action exports and avoids importing `next/headers` in Node unit tests)
  - Thin `"use server"` actions in `app/actions/stremio-addons.ts`: `listStremioAddonsAction`, `addStremioAddonAction`, `toggleStremioAddonAction`, `removeStremioAddonAction`
  - `StremioAddonsCard` rendered inside `ProfileView`

- [ ] **Step 1: Write the failing tests**

Create `tests/services/stremio-addons-actions.test.ts` importing from `@/services/stremio-addon.manager` and testing:
1. Review Focus #5: `addStremioAddonCore`, `toggleStremioAddonCore`, and `removeStremioAddonCore` return `{ error: "Debes iniciar sesión para administrar addons." }` and do NOT mutate SQLite when `isAuthenticated()` returns `false`.
2. When authenticated, `addStremioAddonCore` rejects private/HTTP URLs via `validatePublicAddonUrl`, fetches & validates `manifest.json`, persists the addon in `:memory:` SQLite, and returns `{ addon }`.
3. `toggleStremioAddonCore` and `removeStremioAddonCore` toggle and delete the saved addon cleanly.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/stremio-addons-actions.test.ts`
Expected: FAIL (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implement `services/stremio-addon.manager.ts`, `app/actions/stremio-addons.ts`, `components/ui/StremioAddonsCard.tsx`, and mount in `components/ui/ProfileView.tsx`**

1. In `services/stremio-addon.manager.ts`: export `listStremioAddonsCore`, `addStremioAddonCore`, `toggleStremioAddonCore`, `removeStremioAddonCore` taking injectable `{ isAuthenticated, db, envUrls, fetchManifest }`.
2. In `app/actions/stremio-addons.ts` (`"use server"`): export ONLY async Server Actions (`listStremioAddonsAction`, `addStremioAddonAction`, `toggleStremioAddonAction`, `removeStremioAddonAction`), reading `pb_auth` from `cookies()` and verifying with `verifyPbToken`.
3. In `components/ui/StremioAddonsCard.tsx` (`"use client"`):
   - Clean obsidian/glass card matching `ProfileView.tsx` (`bg-[#131519] border border-white/10 rounded-2xl p-6 sm:p-8`).
   - Form to paste any `https://.../manifest.json` URL + **"Validar y agregar"** button with loading state and inline error/success alert.
   - List of installed addons (showing name, description, `env` badge for read-only server addons vs enable/disable toggle + delete button for DB addons).
   - Collapsible **"¿Cómo funcionan los addons Stremio y dónde conseguirlos?"** help panel explaining in 3 plain Spanish steps: what a `manifest.json` URL is, where to browse free HTTP/Spanish addons (`stremio-addons.net`), and how to connect a self-hosted Docker addon via `STREMIO_ADDON_URLS`.
4. In `components/ui/ProfileView.tsx`: render `<StremioAddonsCard />` cleanly below the security/password card inside the main container.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/stremio-addons-actions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/stremio-addon.manager.ts app/actions/stremio-addons.ts components/ui/StremioAddonsCard.tsx components/ui/ProfileView.tsx tests/services/stremio-addons-actions.test.ts
git commit -m "feat(stremio): add authenticated addon management actions and guided /profile UI"
```

---

### Final Verification

- [ ] Run TypeScript type-check: `npx tsc --noEmit` (Expected: exit code `0`).
- [ ] Run ESLint on all created/modified files (Expected: `0` errors).
- [ ] Run full unit test suite: `npm test` (Expected: all tests pass, `0` failures).
- [ ] Run live verification trace against **`Dexter 8x08` (`serie/tmdb--1405`)** confirming `gnula` now extracts a healthy Latino Vidara stream automatically.
