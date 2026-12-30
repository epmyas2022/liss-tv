# Protected `/fuentes` Admin Page, Real Quality Detection & Stream Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the clipped `CustomSourcesModal` with a dedicated, mobile-first protected `/fuentes` admin workspace featuring global saved-source management, integrated TMDB search, real series season/episode selection with saved counts, real video quality detection/filtering (`360p`–`2160p`), and live proxy stream preview (with optional OK.ru `<iframe>` toggle).

**Architecture:** Extend SQLite `custom_sources` idempotently with quality and media snapshot columns; extract video resolution tiers from OK.ru `videos[]` and HLS `#EXT-X-STREAM-INF` manifests; expose SSRF-safe preview and TMDB admin Server Actions gated by PocketBase + `CUSTOM_SOURCES_ADMIN_EMAILS`; build the Server-Component-guarded `/fuentes` route with a `hls.js` preview player and responsive tabs/2-column UI; and wire all Detail, Player, and Profile entry points to `/fuentes` while deleting the old modal.

**Tech Stack:** Next.js App Router, TypeScript (`strict`, zero `any`), SQLite (`better-sqlite3`), `hls.js` (`^1.7.4`, already installed), Node `node:test`, Tailwind CSS, `lucide-react`.

**Spec:** `docs/superpowers/specs/2026-12-30-custom-sources-admin-page-design.md`

## Global Constraints

- TypeScript `strict` enabled; zero `any`, zero `@ts-ignore`, zero new npm dependencies.
- Preserve SSRF hardening: `previewCustomSourceInput`, `validateAndProbeCustomSource`, and `resolveCustomSourceStream` must all use `createSafePublicFetch` (`redirect: "manual"`, max 3 hops) and `validatePublicAddonUrlWithDns` on initial URLs, redirects, and extracted candidates.
- Backward-compatible idempotent SQLite migration on `data/movies.db` (`PRAGMA table_info(custom_sources)`): existing rows must keep working with zero data loss.
- Never run DuckDuckGo/OK.ru discovery automatically on page load; only on explicit click of **Buscar en OK.ru**, and never bypass CAPTCHAs.
- Zero live HTTP requests and zero writes to workspace `data/movies.db` inside `npm test`.
- Spanish user-facing copy; English code identifiers and Conventional Commit messages.

## Review Focus

1. **Legacy `custom_sources` table without the 5 new columns:** opening an older `movies.db` must add `max_quality_height`, `available_qualities`, `media_title`, `media_year`, and `poster_url` idempotently without throwing or losing existing rows, and `listAllCustomSources` with `minQualityHeight: 720` must exclude rows whose `max_quality_height` is `NULL`.
2. **Widescreen / cinema aspect-ratio HLS resolutions (e.g., `RESOLUTION=1920x800` or `1280x534`):** `parseHlsMasterQualities` must classify by standard tier using width+height (`1920x800` → `1080p`, `1280x534` → `720p`) so 2.39:1 movies aren't mislabeled as `720p` or `480p` and filtered out.
3. **Previewing a malicious/SSRF or dead URL via `previewCustomSourceAction`:** must enforce the exact same manual-redirect SSRF guard as `addCustomSourceAction`, never write anything to SQLite, and return a clean `{ error }` message.
4. **Unauthenticated vs. non-admin access to `/fuentes`:** missing/invalid `pb_auth` cookie redirects to `/login`; valid user outside `CUSTOM_SOURCES_ADMIN_EMAILS` renders a clean Spanish 403 view without leaking `initialLibrary` rows; non-admins still play saved custom sources normally.
5. **HLS preview lifecycle & switching sources on mobile/desktop:** switching preview between two HLS streams, toggling to the OK.ru `<iframe>`, or closing the preview must destroy the previous `Hls` instance cleanly so audio never keeps playing in the background.

---

### Task 1: Idempotent SQLite Migration, `listAllCustomSources`, and `getCustomSourceCountsByEpisode`

**Files:**
- Modify: `services/custom-source.store.ts`
- Test: `tests/services/custom-source.store.test.ts`

**Interfaces:**
- Extends `CustomSourceRecord` & `UpsertCustomSourceInput` in `services/custom-source.store.ts`:
  - `maxQualityHeight: number | null`
  - `availableQualities: string[]`
  - `mediaTitle: string`
  - `mediaYear: string`
  - `posterUrl: string`
- Produces in `services/custom-source.store.ts`:
  - `export interface ListAllCustomSourcesFilters { search?: string; mediaType?: MediaType; minQualityHeight?: number; }`
  - `export function listAllCustomSources(filters?: ListAllCustomSourcesFilters, options?: CustomSourceStoreOptions): CustomSourceRecord[]`
  - `export function getCustomSourceCountsByEpisode(tmdbId: number, options?: CustomSourceStoreOptions): Record<string, number>`

- [ ] **Step 1: Write failing tests in `tests/services/custom-source.store.test.ts`**

Add tests covering:
- Legacy DB migration: create the old 12-column `custom_sources` table manually in `:memory:`, insert a row, then call `listCustomSources` / `listAllCustomSources` and assert the existing row survives with defaults (`maxQualityHeight: null`, `availableQualities: []`, `mediaTitle: ""`, `mediaYear: ""`, `posterUrl: ""`) and new rows persist all 5 new columns.
- `listAllCustomSources`: filters by `search` (matching `mediaTitle`, `videoTitle`, `label`, `hostName`), `mediaType`, and `minQualityHeight` (excluding rows with `maxQualityHeight: null` or `< minQualityHeight`).
- `getCustomSourceCountsByEpisode`: returns `{ "8:8": 2, "8:9": 1 }` for `tmdbId: 1405` while ignoring movies and other series IDs.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/custom-source.store.test.ts`
Expected: FAIL (missing exports / columns).

- [ ] **Step 3: Implement schema migration and query helpers in `services/custom-source.store.ts`**

Add the 5 columns to `CREATE TABLE IF NOT EXISTS custom_sources`, run an idempotent `PRAGMA table_info(custom_sources)` migration adding any missing column via `ALTER TABLE`, preserve/update the new fields on upsert (preserving existing non-empty `media_title`/`media_year`/`poster_url` when an upsert passes empty strings), serialize/parse `available_qualities` safely as JSON string array, and implement `listAllCustomSources` + `getCustomSourceCountsByEpisode`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/custom-source.store.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add services/custom-source.store.ts tests/services/custom-source.store.test.ts
git commit -m "feat(custom-sources): migrate SQLite schema for quality and library metadata with global list and episode counts"
```

---

### Task 2: Real Quality Detection (`OkRuExtractor` + HLS Master Parser), `previewCustomSourceInput`, Quality-Ranked OK.ru Search, and Alternative Badges

**Files:**
- Modify: `strategies/_shared/extractors/okru.extractor.ts`
- Modify: `strategies/_shared/extractors/index.ts`
- Modify: `services/custom-source.service.ts`
- Modify: `services/okru-search.service.ts`
- Modify: `services/tmdb-source-resolver.service.ts`
- Test: `tests/strategies/_shared/okru-extractor.test.ts`
- Test: `tests/services/custom-source.service.test.ts`
- Test: `tests/services/okru-search.service.test.ts`
- Test: `tests/services/tmdb-source-resolver.test.ts`

**Interfaces:**
- Produces in `strategies/_shared/extractors/okru.extractor.ts` (re-exported in `index.ts`):
  - Extends `OkRuVideoMetadata` with `maxQualityHeight: number | null; availableQualities: string[];`
- Produces in `services/custom-source.service.ts`:
  - `export function parseHlsMasterQualities(manifestText: string): { maxQualityHeight: number | null; availableQualities: string[] }`
  - Extends `ValidatedCustomSource` with `maxQualityHeight: number | null; availableQualities: string[];`
  - `export interface CustomSourcePreview extends ValidatedCustomSource { streamUrl: string; referer: string; okRuEmbedUrl: string | null; }`
  - `export async function previewCustomSourceInput(rawInput: string, deps?: CustomSourceServiceDeps): Promise<CustomSourcePreview>`
- Produces in `services/okru-search.service.ts`:
  - Extends `OkRuSuggestion` with `maxQualityHeight: number | null; availableQualities: string[];`

- [ ] **Step 1: Write failing tests across the 4 test files**

1. `tests/strategies/_shared/okru-extractor.test.ts`: `parseOkRuMetadataFromHtml` maps `videos: [{ name: "low", ... }, { name: "sd", ... }, { name: "full", ... }]` to `availableQualities: ["360p", "480p", "1080p"]` and `maxQualityHeight: 1080`.
2. `tests/services/custom-source.service.test.ts`:
   - `parseHlsMasterQualities` parses standard (`1280x720`, `1920x1080`) and widescreen cinema (`1920x800` → `1080p`, `1280x534` → `720p`) variants cleanly, deduplicated and sorted ascending.
   - `previewCustomSourceInput` returns `{ streamUrl: "/api/video/m3u8?...", okRuEmbedUrl: "https://ok.ru/videoembed/4736989530741", maxQualityHeight: 1080, availableQualities: ["480p", "720p", "1080p"] }` without touching SQLite, and blocks redirect SSRF with `CustomSourceError(400)`.
   - `validateAndProbeCustomSource` extracts `maxQualityHeight` from direct `.m3u8` master playlist when probing a direct HLS URL.
3. `tests/services/okru-search.service.test.ts`: returns `maxQualityHeight` & `availableQualities` on each suggestion and ranks a `1080p` 93-min match above a `360p` 93-min copy.
4. `tests/services/tmdb-source-resolver.test.ts`: `resolveTmdbSources` formats custom alternative title with quality prefix (`"1080p · OK.ru · Latino"`) when `maxQualityHeight` is present and not already inside `label`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/okru-extractor.test.ts tests/services/custom-source.service.test.ts tests/services/okru-search.service.test.ts tests/services/tmdb-source-resolver.test.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement quality extraction, preview resolution, ranking boost, and alternative badge formatting**

- `okru.extractor.ts`: add `OKRU_QUALITY_HEIGHT` map (`mobile: 144`, `lowest: 240`, `low: 360`, `sd: 480`, `hd: 720`, `full: 1080`, `quad: 1440`, `ultra: 2160`) and derive sorted `availableQualities` + `maxQualityHeight` in `parseOkRuMetadataFromHtml`.
- `custom-source.service.ts`: implement `parseHlsMasterQualities` (normalizing cinema aspect-ratio variants via width/height tier: `w >= 3800 || h >= 2160 → 2160`, `w >= 2500 || h >= 1440 → 1440`, `w >= 1800 || h >= 1080 → 1080`, `w >= 1200 || h >= 720 → 720`, `w >= 800 || h >= 480 → 480`, `w >= 600 || h >= 360 → 360`, `w >= 400 || h >= 240 → 240`, else `144`), inspect HLS master playlist via `safeFetch` when quality metadata is still unknown, and export `previewCustomSourceInput`.
- `okru-search.service.ts`: surface `maxQualityHeight` & `availableQualities` on `OkRuSuggestion` and add quality scoring (`>= 1080: +20`, `>= 720: +12`, `>= 480: +4`, `<= 360: -15`).
- `tmdb-source-resolver.service.ts`: prefix `${record.maxQualityHeight}p · ` in `mapCustomSourcesToAlternatives` when `record.maxQualityHeight` is positive and not already present in `label`.

- [ ] **Step 4: Run targeted tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/okru-extractor.test.ts tests/services/custom-source.service.test.ts tests/services/okru-search.service.test.ts tests/services/tmdb-source-resolver.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/extractors/okru.extractor.ts strategies/_shared/extractors/index.ts services/custom-source.service.ts services/okru-search.service.ts services/tmdb-source-resolver.service.ts tests/strategies/_shared/okru-extractor.test.ts tests/services/custom-source.service.test.ts tests/services/okru-search.service.test.ts tests/services/tmdb-source-resolver.test.ts
git commit -m "feat(custom-sources): extract real OK.ru/HLS video quality, add preview resolution, and boost HD ranking"
```

---

### Task 3: Authenticated Admin Manager & Server Actions (`preview`, `listAll`, `episodeCounts`, `searchTmdb`, `getTmdbTarget`)

**Files:**
- Modify: `services/custom-source.manager.ts`
- Modify: `app/actions/custom-sources.ts`
- Test: `tests/services/custom-sources-actions.test.ts`

**Interfaces:**
- Produces in `services/custom-source.manager.ts`:
  - `export interface TmdbAdminSearchItem { tmdbId: number; mediaType: MediaType; title: string; year: string; image: string; rating: string; }`
  - `export interface TmdbAdminEpisodeItem { season: number; episode: number; title: string; numberEpisode: string; savedCount: number; }`
  - `export interface TmdbAdminSeasonGroup { seasonNumber: number; name: string; episodes: TmdbAdminEpisodeItem[]; }`
  - `export interface TmdbAdminTargetDetail { tmdbId: number; mediaType: MediaType; title: string; year: string; posterUrl: string; runtimeMinutes?: number; seasons: TmdbAdminSeasonGroup[]; episodeCounts: Record<string, number>; }`
  - `export async function previewCustomSourceForManager(token: string | null, rawInput: string, deps?: CustomSourceManagerDeps): Promise<{ preview: CustomSourcePreview } | { error: string }>`
  - `export async function listAllCustomSourcesForManager(token: string | null, filters?: ListAllCustomSourcesFilters, deps?: CustomSourceManagerDeps): Promise<{ sources: CustomSourceRecord[] } | { error: string }>`
  - `export async function getCustomSourceEpisodeCountsForManager(token: string | null, tmdbId: number, deps?: CustomSourceManagerDeps): Promise<{ counts: Record<string, number> } | { error: string }>`
  - `export async function searchTmdbForCustomSourcesManager(token: string | null, query: string, deps?: CustomSourceManagerDeps): Promise<{ items: TmdbAdminSearchItem[] } | { error: string }>`
  - `export async function getTmdbTargetForCustomSourcesManager(token: string | null, mediaType: MediaType, tmdbId: number, deps?: CustomSourceManagerDeps): Promise<{ target: TmdbAdminTargetDetail } | { error: string }>`
- Produces in `app/actions/custom-sources.ts`:
  - `previewCustomSourceAction`, `listAllCustomSourcesAction`, `getCustomSourceEpisodeCountsAction`, `searchTmdbForCustomSourcesAction`, `getTmdbTargetForCustomSourcesAction`.

- [ ] **Step 1: Write failing tests in `tests/services/custom-sources-actions.test.ts`**

Add tests covering:
- Unauthenticated and non-admin tokens are rejected across `preview`, `listAll`, `episodeCounts`, `searchTmdb`, and `getTmdbTarget`.
- `addCustomSourceForManager` persists `mediaTitle`, `mediaYear`, `posterUrl`, `maxQualityHeight`, and `availableQualities`, and `listAllCustomSourcesForManager` filters them by `search` and `minQualityHeight`.
- `previewCustomSourceForManager` returns `{ preview }` without mutating SQLite.
- `getTmdbTargetForCustomSourcesManager` merges mocked TMDB series seasons/episodes with SQLite `getCustomSourceCountsByEpisode` so saved episodes carry `savedCount > 0`.
- Non-string runtime inputs (e.g., `""` / malformed values) return `{ error }` cleanly without throwing `TypeError`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/custom-sources-actions.test.ts`
Expected: FAIL (missing exports).

- [ ] **Step 3: Implement manager functions and Server Actions**

Extend `CustomSourceManagerDeps` with optional `previewSource`, `searchTmdbCatalog`, and `fetchTmdbDetail` for clean unit testing; add defensive `typeof` checks at the boundary; export all 5 new Server Actions in `app/actions/custom-sources.ts`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/custom-sources-actions.test.ts`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add services/custom-source.manager.ts app/actions/custom-sources.ts tests/services/custom-sources-actions.test.ts
git commit -m "feat(custom-sources): add authenticated preview, global library, episode counts, and TMDB search actions"
```

---

### Task 4: Protected `/fuentes` Route, Inline `SourcePreviewPlayer`, and Responsive `CustomSourcesAdminClient`

**Files:**
- Create: `app/fuentes/page.tsx`
- Create: `components/fuentes/SourcePreviewPlayer.tsx`
- Create: `components/fuentes/CustomSourcesAdminClient.tsx`

**Interfaces:**
- Consumes: `canManageCustomSources`, `listAllCustomSources`, `getCustomSourceCountsByEpisode`, `getTmdbDetail`, and all Server Actions from `app/actions/custom-sources.ts`.
- `SourcePreviewPlayerProps`: `{ preview: CustomSourcePreview; saving?: boolean; onSave?: () => void; onClose: () => void; }`
- `CustomSourcesAdminClientProps`: `{ initialLibrary: CustomSourceRecord[]; initialTarget: TmdbAdminTargetDetail | null; initialSeason?: number; initialEpisode?: number; initialTab?: "editor" | "library"; }`

- [ ] **Step 1: Implement `components/fuentes/SourcePreviewPlayer.tsx`**

Build compact `aspect-video` preview card using `hls.js` (`Hls.isSupported()` with native `canPlayType("application/vnd.apple.mpegurl")` Safari fallback) for `mediaType === "hls"` and direct `<video controls src={preview.streamUrl}>` for `mp4`:
- Always destroy any previous `Hls` instance and pause/reset `<video>` on `preview.streamUrl` change, mode toggle (`video` ↔ `iframe`), or unmount (Review Focus #5).
- Display quality badge (`1080p`, `720p`, etc.) + list of detected qualities + duration + video title.
- When `preview.okRuEmbedUrl` exists, offer a secondary button **"Ver en iframe OK.ru"** / **"Volver al reproductor"** (renders `<iframe src={preview.okRuEmbedUrl} allowFullScreen className="w-full h-full border-0" />`).
- Provide optional **"Guardar esta fuente"** CTA + **Cerrar** button.

- [ ] **Step 2: Implement `components/fuentes/CustomSourcesAdminClient.tsx`**

Build the mobile-first + desktop 2-column workspace (`pb-24` to clear mobile bottom nav, zero horizontal overflow):
- **Mobile (`< lg`):** sticky segmented tabs **`Agregar / Editar`** and **`Biblioteca (${library.length})`**.
- **Desktop (`>= lg`):** 2-column layout (`lg:grid-cols-12`: left 5 cols TMDB search + selected title/episode selector + compact library toggle/list; right 7 cols active title header + inline `SourcePreviewPlayer` + URL/`<iframe>` paste form + OK.ru on-demand search with quality filters + saved sources for the selected title/episode).
- **TMDB Search:** debounced input (350 ms) calling `searchTmdbForCustomSourcesAction`; tapping a result calls `getTmdbTargetForCustomSourcesAction` and switches to the editor with real poster, year, duration, and (for series) season pills + episode list showing green `✓ N` badges.
- **Editor form:** single paste box (`URL o <iframe>`), 4 language pills (`Latino`, `Español`, `Sub`, `Original`), **Previsualizar** button (`previewCustomSourceAction`), and **Probar y guardar** button (`addCustomSourceAction` passing `mediaTitle`, `mediaYear`, `posterUrl`).
- **On-demand OK.ru search:** explicit **Buscar en OK.ru** button + quality filter pills (`Todas`, `≥ 480p`, `≥ 720p`, `1080p+`) filtering fetched suggestions client-side; each candidate shows color-coded quality pill, duration, HLS badge, title, **Previsualizar (`👁`)**, and **Usar (`+`)**.
- **Biblioteca global:** instant search + type filter (`Todas` / `Películas` / `Series`) + min-quality filter (`Todas` / `≥ 720p` / `1080p+`), showing poster, title, `T#E#` badge for series, quality pill, host, language, and quick actions: **Abrir en editor**, **Ir a ficha**, **Previsualizar**, and **Eliminar**.

- [ ] **Step 3: Implement Server-Component-protected `app/fuentes/page.tsx`**

- Extract `pb_auth` token from `await cookies()`; call `canManageCustomSources(token)`:
  - If `!token` or invalid session → `redirect("/login")`.
  - If valid session but `!allowed` → render clean Spanish 403 card with `<Navbar />` and link back to `/` (never leak `initialLibrary`).
- When `allowed`, load `initialLibrary = listAllCustomSources()` and (if `searchParams.tmdbId` is a valid positive integer and `type` is `"movie"` or `"serie"`) hydrate `initialTarget` via `getTmdbDetail` + `getCustomSourceCountsByEpisode`, rendering `<Navbar />` + `<CustomSourcesAdminClient ... />`.

- [ ] **Step 4: Run type-check and ESLint on the new files**

Run: `npx tsc --noEmit; npx eslint app/fuentes/page.tsx components/fuentes/SourcePreviewPlayer.tsx components/fuentes/CustomSourcesAdminClient.tsx`
Expected: `tsc` exit 0, `eslint` 0 errors.

- [ ] **Step 5: Commit**

```bash
git add app/fuentes/page.tsx components/fuentes/SourcePreviewPlayer.tsx components/fuentes/CustomSourcesAdminClient.tsx
git commit -m "feat(ui): add protected /fuentes admin workspace with HLS preview, quality filters, and series episode picker"
```

---

### Task 5: Wire Detail, Player & Profile Entry Points, Delete Cramped Modal, and Full Verification

**Files:**
- Create: `components/ui/CustomSourcesProfileCard.tsx`
- Modify: `components/ui/CustomSourcesButton.tsx`
- Modify: `components/PlayerView.tsx`
- Modify: `components/ui/ProfileView.tsx`
- Delete: `components/ui/CustomSourcesModal.tsx`

**Interfaces:**
- `CustomSourcesButton`: preserves existing props (minus unused modal callbacks if optional) and renders `<Link href="/fuentes?type=...&tmdbId=...">` when `allowed === true`.
- `PlayerView`: navigates via `router.push("/fuentes?type=...&tmdbId=...&season=...&episode=...")` when **+ Agregar fuente** is clicked; removes `<CustomSourcesModal />` usage.
- `CustomSourcesProfileCard`: checks `canManageCustomSourcesAction()` on mount, renders `null` when `!allowed`, and renders a compact card beside `<StremioAddonsCard />` in `ProfileView.tsx` linking to `/fuentes`.

- [ ] **Step 1: Update `CustomSourcesButton.tsx`, `PlayerView.tsx`, `ProfileView.tsx`, create `CustomSourcesProfileCard.tsx`, and delete `CustomSourcesModal.tsx`**

Build `/fuentes` query string cleanly (`type`, `tmdbId`, optional `season`, `episode`); remove all imports/references to `CustomSourcesModal.tsx` and delete the file so no dead code remains.

- [ ] **Step 2: Run full type-check, ESLint on all touched files, and complete `npm test` suite**

Run: `npx tsc --noEmit; npx eslint strategies/_shared/extractors/okru.extractor.ts strategies/_shared/extractors/index.ts services/custom-source.store.ts services/custom-source.service.ts services/okru-search.service.ts services/custom-source.manager.ts services/tmdb-source-resolver.service.ts app/actions/custom-sources.ts app/fuentes/page.tsx components/fuentes/SourcePreviewPlayer.tsx components/fuentes/CustomSourcesAdminClient.tsx components/ui/CustomSourcesButton.tsx components/ui/CustomSourcesProfileCard.tsx components/ui/ProfileView.tsx components/PlayerView.tsx; npm test`
Expected: `tsc` exit 0, `eslint` 0 errors, full `npm test` 100% PASS.

- [ ] **Step 3: Commit**

```bash
git add -A components/ui/CustomSourcesButton.tsx components/ui/CustomSourcesProfileCard.tsx components/ui/ProfileView.tsx components/PlayerView.tsx components/ui/CustomSourcesModal.tsx
git commit -m "feat(ui): route detail, player, and profile entry points to /fuentes and remove clipped modal"
```
