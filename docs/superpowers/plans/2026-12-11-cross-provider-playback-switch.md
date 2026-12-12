# Cross-Provider Playback Switch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable users to discover and switch to alternate enabled providers for the current movie or series episode during playback (and automatically on stream errors) across both the Web/SmartTV UI (`PlayerView`) and the `/api/v1` Smart TV REST API.

**Architecture:** Build a single provider-agnostic server service (`services/cross-provider.service.ts`) that queries enabled drivers via `DriverRegistry` and `buildProviderInfoList` in parallel with per-provider timeouts, scores title matches, and resolves exact episode links from `driver.getDetail` on demand. Expose this service through Server Actions (`app/actions/movie.ts`) for `PlayerView` + `AlternateProvidersPanel`, and through `GET /api/v1/alternatives` + optional `resolveEpisodeFromDetail: true` on `POST /api/v1/stream` for Smart TV clients.

**Tech Stack:** Next.js App Router, TypeScript (strict), React 19, `@noriginmedia/norigin-spatial-navigation-react`, Node.js native test runner (`node:test`, `node:assert/strict`).

**Spec:** `docs/superpowers/specs/2026-12-11-cross-provider-playback-switch-design.md`

## Global Constraints

- TypeScript `strict` enabled; no `any` or `@ts-ignore`.
- Never import concrete provider modules (`strategies/<provider>/...`) outside the registry; use `DriverRegistry` and `MovieDriver`.
- Use `buildProviderInfoList` (`services/v1-catalog.service.ts`) as the single source of truth for enabled providers and movie/series capabilities (`solo-latino` and `cinecalidad` disabled; `serieslan` series-only).
- Never modify the global `liss_provider` cookie when switching providers in the player.
- Keep `moviePreview`, `continueWatching` (PocketBase), and `NextEpisode` bound to the original item when switching providers in `PlayerView`.
- All unit tests mock drivers/fetch and never call live upstream sites.

## Review Focus

1. One slow or hanging provider during `findAlternateProviders`: must time out at `perProviderTimeoutMs` (default `5_000 ms`) without blocking or failing results from healthy providers (pinned in Task 1).
2. Unrelated search noise returned by a provider (e.g. completely different title): must be filtered out by the title-similarity threshold (`>= 0.6` token overlap or containment/exact match) (pinned in Task 1).
3. Series episode matching across heterogeneous season/episode formats (`"Temporada 5"` / `"5"`, `"5x02"` / `"Episodio 2"` / `"2"`): `resolveAlternateStream` must locate the exact `(season, episode)` and return `AlternateEpisodeNotFoundError` (mapped to `404 NOT_FOUND` in `/api/v1/stream`) when missing (pinned in Tasks 1 & 2).
4. `GET /api/v1/alternatives` called with `type=movie` (from `V1MediaDetail.type`) vs `type=pelicula` vs `type=serie` vs `type=anime`: must accept all four and exclude `serieslan` for movies (pinned in Task 2).
5. `POST /api/v1/stream` without `resolveEpisodeFromDetail`: existing callers must behave identically without extra `getDetail` calls; with `resolveEpisodeFromDetail: true`, it resolves the episode from `driver.getDetail(link)` and returns `404 NOT_FOUND` if missing (pinned in Task 2).

---

### Task 1: Shared Cross-Provider Service (`services/cross-provider.service.ts`)

**Files:**
- Create: `services/cross-provider.service.ts`
- Test: `tests/services/cross-provider.service.test.ts`

**Interfaces:**
- Consumes: `DriverRegistry` (`drivers/registry.ts`), `buildProviderInfoList` (`services/v1-catalog.service.ts`), `MovieDriver`, `MediaType`, `Season`, `Episode`, `Url` (`types/movie.ts`)
- Produces:
  - `export type AlternateContentTypeInput = "movie" | "pelicula" | "serie" | "anime";`
  - `export interface AlternateProviderMatch { provider: string; providerName: string; title: string; link: string; image: string | null; year: string | null; type: MediaType | null; context: Record<string, unknown> | null; score: number; }`
  - `export interface FindAlternateProvidersInput { title: string; type?: AlternateContentTypeInput; excludeProvider?: string; season?: number | string; episode?: number | string; perProviderTimeoutMs?: number; }`
  - `export interface FindAlternateProvidersResult { query: string; alternatives: AlternateProviderMatch[]; }`
  - `export interface ResolveAlternateStreamInput { provider: string; link: string; season?: number | string; episode?: number | string; detailContext?: Record<string, unknown>; language?: string; }`
  - `export class AlternateEpisodeNotFoundError extends Error`
  - `export function cleanSearchTitle(rawTitle: string): string`
  - `export function scoreTitleMatch(queryTitle: string, candidateTitle: string): number`
  - `export function findEpisodeInSeasons(seasons: Season[] | undefined, season: number, episode: number): Episode | null`
  - `export async function findAlternateProviders(input: FindAlternateProvidersInput, deps?: CrossProviderDeps): Promise<FindAlternateProvidersResult>`
  - `export async function resolveAlternateStream(input: ResolveAlternateStreamInput, deps?: CrossProviderDeps): Promise<Url>`

- [ ] **Step 1: Write the failing tests in `tests/services/cross-provider.service.test.ts`**

Cover:
- `cleanSearchTitle` strips `(2020)`, `Temporada 5`, `S05E02`, `5x02`.
- `findAlternateProviders` excludes `excludeProvider`, excludes disabled providers (`solo-latino`, `cinecalidad`), excludes `serieslan` for `type: "movie"`, tolerates a hanging/throwing provider within `perProviderTimeoutMs`, filters out unrelated titles (`score < 0.6`), and sorts results by descending `score`.
- `findEpisodeInSeasons` matches `"Temporada 5"` + `"5x02"`, `"5"` + `"2"`, and `"Season 5"` + `"Episodio 2"`.
- `resolveAlternateStream` calls `driver.getDetail(link)` for series, picks the matching `episode.link` and merged `episode.context`, and passes them to `driver.getUrl`; throws `AlternateEpisodeNotFoundError` when the episode does not exist in `detail.episodes`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/cross-provider.service.test.ts`
Expected: FAIL (`Cannot find module '../../services/cross-provider.service.ts'`).

- [ ] **Step 3: Implement `services/cross-provider.service.ts`**

- Implement `cleanSearchTitle`, `normalizeForComparison`, `scoreTitleMatch` (1.0 exact, 0.85 containment, token Jaccard/overlap `>= 0.6`, else 0), `parsePositiveInt`, and `findEpisodeInSeasons`.
- Implement `findAlternateProviders`: filter providers via `buildProviderInfoList`, run `driver.getAll({ search: query, pageNumber: 1 })` in parallel via `Promise.allSettled` with `withTimeout` (`perProviderTimeoutMs ?? 5_000`), pick best matching item per provider with `score >= 0.6` (and compatible `type` if item has explicit `type`), sort descending by `score`.
- Implement `resolveAlternateStream`: resolve driver via `DriverRegistry.resolveDriverForContent(provider)`; if `season` & `episode` are valid positive ints, call `driver.getDetail(link)` and locate episode with `findEpisodeInSeasons`; throw `AlternateEpisodeNotFoundError` if not found; call `driver.getUrl(targetLink, options)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/cross-provider.service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/cross-provider.service.ts tests/services/cross-provider.service.test.ts
git commit -m "feat(services): add cross-provider search and episode stream resolution service"
```

---

### Task 2: Smart TV API v1 (`GET /api/v1/alternatives` & `POST /api/v1/stream`)

**Files:**
- Modify: `utils/api-v1.ts`
- Create: `app/api/v1/alternatives/route.ts`
- Modify: `services/v1-catalog.service.ts:522-660`
- Modify: `app/api/v1/stream/route.ts:90-142`
- Test: `tests/api/v1-routes.test.ts`

**Interfaces:**
- Consumes: `findAlternateProviders`, `resolveAlternateStream`, `AlternateEpisodeNotFoundError`, `AlternateContentTypeInput` from `services/cross-provider.service.ts`
- Produces:
  - `export interface V1AlternateProviderItem` and `export interface V1AlternativesResponse` in `utils/api-v1.ts`
  - `GET /api/v1/alternatives` route handler in `app/api/v1/alternatives/route.ts`
  - `resolveEpisodeFromDetail?: boolean` optional field in `POST /api/v1/stream` and `getStreamPayload`

- [ ] **Step 1: Write the failing tests in `tests/api/v1-routes.test.ts`**

Add tests for:
- `GET /api/v1/alternatives` rejects unauthenticated requests with `401 UNAUTHORIZED` and missing `title` with `400 INVALID_REQUEST`.
- `GET /api/v1/alternatives?title=Legends+of+Tomorrow&type=movie&excludeProvider=megadede` returns `200` with `{ query, alternatives }` and accepts `"movie"`, `"pelicula"`, `"serie"`, `"anime"`, rejecting invalid `type` with `400 INVALID_REQUEST`.
- `POST /api/v1/stream` with `resolveEpisodeFromDetail: true`, `provider`, `link`, `season`, `episode` resolves the episode via `driver.getDetail` + `driver.getUrl`, and returns `404 NOT_FOUND` when the episode is missing in that provider.
- `POST /api/v1/stream` without `resolveEpisodeFromDetail` does NOT call `driver.getDetail`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/api/v1-routes.test.ts`
Expected: FAIL (`Cannot find module '../../app/api/v1/alternatives/route.ts'`).

- [ ] **Step 3: Implement `utils/api-v1.ts`, `app/api/v1/alternatives/route.ts`, `services/v1-catalog.service.ts`, and `app/api/v1/stream/route.ts`**

- Add `V1AlternateProviderItem` and `V1AlternativesResponse` types to `utils/api-v1.ts`.
- Create `app/api/v1/alternatives/route.ts` with `requireV1Auth(req)`, validation of `title` (required), `type` (optional, must be one of `movie | pelicula | serie | anime`), `excludeProvider`, `season`, `episode`, delegating to `findAlternateProviders`.
- In `app/api/v1/stream/route.ts`: parse optional boolean `resolveEpisodeFromDetail` (400 if non-boolean when present) and pass to `getStreamPayload`.
- In `services/v1-catalog.service.ts`: when `input.resolveEpisodeFromDetail` is `true` and `resolvedSeason !== undefined && resolvedEpisode !== undefined`, call `resolveAlternateStream` (mapping `AlternateEpisodeNotFoundError` to `new V1ApiError(404, "NOT_FOUND", err.message)`) before formatting `V1StreamResponse`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/api/v1-routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add utils/api-v1.ts app/api/v1/alternatives/route.ts services/v1-catalog.service.ts app/api/v1/stream/route.ts tests/api/v1-routes.test.ts
git commit -m "feat(api-v1): add GET /api/v1/alternatives and resolveEpisodeFromDetail in POST /api/v1/stream"
```

---

### Task 3: Server Actions and `AlternateProvidersPanel` UI Component

**Files:**
- Modify: `app/actions/movie.ts`
- Create: `components/ui/AlternateProvidersPanel.tsx`

**Interfaces:**
- Consumes: `findAlternateProviders`, `resolveAlternateStream`, `AlternateProviderMatch`, `FindAlternateProvidersInput`, `ResolveAlternateStreamInput` (`services/cross-provider.service.ts`)
- Produces:
  - `export async function findAlternateProvidersAction(input: FindAlternateProvidersInput): Promise<FindAlternateProvidersResult | { error: string }>`
  - `export async function resolveAlternateStreamAction(input: ResolveAlternateStreamInput): Promise<Url | { error: string }>`
  - `export function AlternateProvidersPanel(props: AlternateProvidersPanelProps)` (supports both `"overlay"` mode in player top bar and `"inline"` mode on error screen, using `FocusElementProvider` for Smart TV remote navigation).

- [ ] **Step 1: Add `findAlternateProvidersAction` and `resolveAlternateStreamAction` to `app/actions/movie.ts`**

Wrap `findAlternateProviders` and `resolveAlternateStream` in try/catch returning `{ error: message }` on failure (matching `getMovieUrl` convention).

- [ ] **Step 2: Create `components/ui/AlternateProvidersPanel.tsx`**

Implement a clean, focused `"use client"` component displaying:
- Loading state (`Spinner` + `"Buscando en otros proveedores..."`).
- Empty state (`"No se encontraron coincidencias en otros proveedores."`).
- List of `AlternateProviderMatch` items (provider badge/name, matched title, year), each wrapped in `FocusElementProvider` so Smart TV D-pad + Enter works identically to click/touch.
- Per-item loading spinner when `resolvingProvider === item.provider`, active badge when `activeProvider === item.provider`, and inline error message (`itemErrors[item.provider]`) if a selected provider fails (e.g., episode not available).

- [ ] **Step 3: Verify TypeScript compilation and lint**

Run: `npx tsc --noEmit` and `npx eslint app/actions/movie.ts components/ui/AlternateProvidersPanel.tsx`
Expected: 0 errors, 0 warnings.

- [ ] **Step 4: Commit**

```bash
git add app/actions/movie.ts components/ui/AlternateProvidersPanel.tsx
git commit -m "feat(ui): add cross-provider server actions and AlternateProvidersPanel component"
```

---

### Task 4: Integrate `AlternateProvidersPanel` into `PlayerView.tsx` & Final Verification

**Files:**
- Modify: `components/PlayerView.tsx`

**Interfaces:**
- Consumes: `findAlternateProvidersAction`, `resolveAlternateStreamAction` (`app/actions/movie.ts`), `AlternateProvidersPanel` (`components/ui/AlternateProvidersPanel.tsx`)
- Produces: updated `PlayerView` with:
  - Top-bar **"Proveedores"** button (with `FocusElementProvider` and active provider badge when switched) toggling `AlternateProvidersPanel` in `"overlay"` mode.
  - Automatic `findAlternateProvidersAction` call when `errorMessage` is set or `!primaryUrl`, rendering `AlternateProvidersPanel` inline on the error screen.
  - `handleSelectAlternateProvider(match)` capturing `player.current?.currentTime`, resolving via `resolveAlternateStreamAction`, updating `movieUrl`, `overrideStartTime`, `activeStreamProvider`, and clearing `errorMessage` without mutating `moviePreview` or the global provider cookie.

- [ ] **Step 1: Update `components/PlayerView.tsx`**

- Extract episode coordinates (`season`, `episode`) from `moviePreview.context` or `moviePreview.link` (`#sN-eM`) for passing to `findAlternateProvidersAction` and `resolveAlternateStreamAction`.
- Reset local alternate-provider state (`alternatives`, `hasSearchedAlternatives`, `activeStreamProvider`, `overrideStartTime`, `itemErrors`, `isProvidersPanelOpen`) whenever `moviePreview?.link` changes.
- Trigger `loadAlternatives()` automatically when `errorMessage` becomes non-null or `!loading && (!movieUrl || !primaryUrl)`, and lazily when the user clicks **"Proveedores"** in the top bar.
- Wire `startTime={overrideStartTime ?? moviePreview.startTime}` into `<VideoPlayer />`.

- [ ] **Step 2: Run full test suite, type-check, and ESLint on modified files**

Run:
```bash
npm test
npx tsc --noEmit
npx eslint services/cross-provider.service.ts services/v1-catalog.service.ts utils/api-v1.ts app/api/v1/alternatives/route.ts app/api/v1/stream/route.ts app/actions/movie.ts components/ui/AlternateProvidersPanel.tsx components/PlayerView.tsx tests/services/cross-provider.service.test.ts tests/api/v1-routes.test.ts
```
Expected: All unit tests pass, 0 TypeScript errors, 0 ESLint errors on modified files.

- [ ] **Step 3: Commit**

```bash
git add components/PlayerView.tsx
git commit -m "feat(player): integrate cross-provider switcher in PlayerView and error screen"
```
