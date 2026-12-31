# Pending Review Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatically record TMDB movies and TV episodes that have no working traditional provider (or fail fatal non-addon playback) into a SQLite `pending_review_sources` table and manage them in a new **Pendientes** tab inside `/fuentes`.

**Architecture:** A focused SQLite store (`services/pending-review.store.ts`) manages the `pending_review_sources` table in `data/movies.db` alongside `custom_sources`. `resolveTmdbStream` records failures right before the Stremio addon fallback (so addons act strictly as fallback and never suppress pending-review capture), `addCustomSourceForManager` auto-resolves matching entries on save, `PlayerView` reports non-Stremio fatal playback errors for authenticated users, and `/fuentes` renders a responsive **Pendientes (N)** tab via `components/fuentes/PendingReviewTab.tsx`.

**Tech Stack:** Next.js App Router, TypeScript (`strict`), `better-sqlite3`, Node native test runner (`node --import ./tests/register.mjs --test`), Tailwind CSS, `lucide-react`.

**Spec:** `docs/superpowers/specs/2026-12-30-pending-review-sources-design.md`

## Global Constraints

- Reuse existing SQLite database `data/movies.db` with WAL mode; no new npm dependencies.
- Strict TypeScript (`no any`, no `@ts-ignore`, explicit error handling, no empty `catch`).
- Stremio addons (`stremio:*`) are strictly fallback: ignore addon success when deciding whether traditional providers failed, and never record addon errors.
- Recording a pending review must never throw into playback resolution or block Stremio fallback.
- Never pollute workspace `data/movies.db` during `npm test` (use `:memory:` SQLite DBs and injected deps in tests).
- Admin pending-review read/dismiss actions require verified admin PocketBase session; runtime playback failure reporting requires a verified authenticated PocketBase session (any logged-in user).
- UI copy in Spanish; code identifiers and commits in English (Conventional Commits).

## Review Focus

1. **Stremio fallback does not hide missing traditional sources:** When traditional providers return zero matches (or only unverified/similar matches, or all verified traditional providers fail) and a Stremio addon returns a stream, a `pending` row is still recorded — and errors from `stremio:*` providers are ignored.
2. **Lifecycle state transitions (`pending` / `resolved` / `dismissed`):** Recording a new failure on a `dismissed` row keeps `status = 'dismissed'` (no backlog spam), while recording a new failure on a `resolved` row reopens it to `status = 'pending'` and clears `resolved_at`.
3. **Series coordinate guard:** A `serie` missing valid positive integer `season` and `episode` must never insert an orphan `(serie, tmdbId, 0, 0)` row from either `resolveTmdbStream` or `reportPlaybackFailureForUser`.
4. **Fail-safe capture on DB error:** If `recordPendingReview` throws during `resolveTmdbStream`, playback resolution swallows the recording error and continues normally to Stremio fallback (or throws `TmdbNoPlayableSourceError`).
5. **Auth & boundary enforcement:** Non-admin and unauthenticated callers are denied `listPendingReviewsForManager` and `dismissPendingReviewForManager`; `reportPlaybackFailureForUser` rejects unauthenticated callers, accepts authenticated non-admin viewers, ignores `stremio:*` providers, and bounds `lastError` length.

---

### Task 1: SQLite `pending_review_sources` Store

**Files:**
- Create: `services/pending-review.store.ts`
- Test: `tests/services/pending-review.store.test.ts`

**Interfaces:**
- Consumes: `MediaType` from `@/types/movie`, `better-sqlite3`
- Produces (exported from `services/pending-review.store.ts`):
  - `type PendingReviewReason = "no_traditional_sources" | "only_unverified_matches" | "traditional_providers_failed" | "playback_error"`
  - `type PendingReviewStatus = "pending" | "resolved" | "dismissed"`
  - `interface PendingReviewTarget { mediaType: MediaType; tmdbId: number; season?: number; episode?: number }`
  - `interface PendingReviewRecord { id: string; mediaType: MediaType; tmdbId: number; season: number; episode: number; mediaTitle: string; mediaYear: string; posterUrl: string; reason: PendingReviewReason; lastError: string; failureCount: number; status: PendingReviewStatus; firstFailedAt: number; lastFailedAt: number; resolvedAt: number | null }`
  - `interface RecordPendingReviewInput extends PendingReviewTarget { mediaTitle?: string; mediaYear?: string; posterUrl?: string; reason: PendingReviewReason; lastError?: string }`
  - `interface ListPendingReviewsFilters { search?: string; mediaType?: MediaType; status?: PendingReviewStatus }`
  - `interface PendingReviewStoreOptions { db?: DatabaseType; now?: number }`
  - `recordPendingReview(input: RecordPendingReviewInput, options?: PendingReviewStoreOptions): PendingReviewRecord | null`
  - `listPendingReviews(filters?: ListPendingReviewsFilters, options?: PendingReviewStoreOptions): PendingReviewRecord[]`
  - `markPendingReviewResolved(target: PendingReviewTarget, options?: PendingReviewStoreOptions): boolean`
  - `dismissPendingReview(id: string, options?: PendingReviewStoreOptions): boolean`
  - `countPendingReviews(options?: PendingReviewStoreOptions): number`

- [ ] **Step 1: Write the failing tests in `tests/services/pending-review.store.test.ts`**

Cover:
- Creating a movie pending review row (`season: 0, episode: 0, failureCount: 1, status: "pending"`), deduplicating repeated failures on the same `(mediaType, tmdbId, season, episode)` by incrementing `failureCount`, updating `reason`, `lastError`, `lastFailedAt`, preserving `firstFailedAt` and existing non-empty metadata when incoming metadata is empty.
- Series isolation by `(season, episode)` and rejecting invalid series coordinates (`season <= 0` or `episode <= 0` returns `null` without inserting a `0:0` row) and invalid `tmdbId <= 0`.
- Lifecycle transitions (Review Focus #2):
  - `markPendingReviewResolved(target)` sets `status = "resolved"`, sets `resolvedAt`, removes from default `listPendingReviews()`, and reduces `countPendingReviews()`.
  - Subsequent `recordPendingReview` on a `resolved` row reopens it to `status = "pending"`, clears `resolvedAt = null`, and increments `failureCount`.
  - `dismissPendingReview(id)` sets `status = "dismissed"` and removes it from default `listPendingReviews()`.
  - Subsequent `recordPendingReview` on a `dismissed` row keeps `status = "dismissed"` (updates `failureCount` and `lastFailedAt` without reopening).
- Filtering in `listPendingReviews` by `mediaType`, `search` (matches title, lastError, or exact `tmdbId`), and ordering by `lastFailedAt DESC`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/pending-review.store.test.ts`
Expected: FAIL with module not found for `@/services/pending-review.store`.

- [ ] **Step 3: Implement `services/pending-review.store.ts`**

Follow the exact DB initialization pattern from `services/custom-source.store.ts` (`data/movies.db`, WAL mode, `WeakSet<DatabaseType>` for schema init, `global.__pendingReviewsDb`, `UNIQUE(media_type, tmdb_id, season, episode)` and index `(status, last_failed_at DESC)`). Truncate `lastError` to 400 chars max. Return `null` from `recordPendingReview` if `tmdbId <= 0` or if `mediaType === "serie"` without valid positive integer `season` and `episode`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/pending-review.store.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add services/pending-review.store.ts tests/services/pending-review.store.test.ts
git commit -m "feat: add SQLite pending_review_sources store"
```

---

### Task 2: Capture Missing/Failed Traditional Sources in `resolveTmdbStream` (Ignoring Addons)

**Files:**
- Modify: `services/tmdb-source-resolver.service.ts`
- Modify: `tests/services/tmdb-source-resolver.test.ts`

**Interfaces:**
- Consumes: `recordPendingReview`, `type RecordPendingReviewInput`, `type PendingReviewReason` from `./pending-review.store`
- Produces: optional `recordPendingReview?: (input: RecordPendingReviewInput) => void` on `TmdbResolverDeps`

- [ ] **Step 1: Write failing tests in `tests/services/tmdb-source-resolver.test.ts`**

First update the 6 existing `resolveTmdbStream(...)` test calls in `tests/services/tmdb-source-resolver.test.ts` to pass `recordPendingReview: () => {}` so they stay hermetic.
Then add new tests covering:
1. When Priority #1 custom source succeeds → `recordPendingReview` is NOT called.
2. When a verified traditional provider succeeds → `recordPendingReview` is NOT called.
3. When zero traditional providers match AND Stremio addon fallback returns a stream (Review Focus #1) → `resolveTmdbStream` still returns the Stremio URL AND `recordPendingReview` IS called with `reason: "no_traditional_sources"` and the TMDB title/year/poster.
4. When traditional providers return only `medium` / unverified similar matches → `recordPendingReview` IS called with `reason: "only_unverified_matches"`.
5. When verified traditional providers exist but all fail/return empty → `recordPendingReview` IS called with `reason: "traditional_providers_failed"` and `lastError` summarizing provider errors.
6. When `recordPendingReview` throws an error (Review Focus #4) → error is swallowed and `resolveTmdbStream` still falls back to Stremio (or throws `TmdbNoPlayableSourceError` if none).
7. Series missing valid positive `season`/`episode` (Review Focus #3) → `recordPendingReview` is NOT called with `0:0`.

- [ ] **Step 2: Run test to verify new tests fail**

Run: `node --import ./tests/register.mjs --test tests/services/tmdb-source-resolver.test.ts`
Expected: FAIL on the new pending-review capture tests (recorder never invoked).

- [ ] **Step 3: Implement pending-review capture in `services/tmdb-source-resolver.service.ts`**

Add `recordPendingReview?: (input: RecordPendingReviewInput) => void;` to `TmdbResolverDeps`.
In `resolveTmdbStream`, right after the `highConfidence` traditional provider loop finishes without returning a stream and **before** the `if (imdbId)` Stremio addon fallback block:
- Compute `traditionalCandidates = sources.filter(s => !s.provider.startsWith("stremio:") && !s.provider.startsWith("custom:"))`.
- Determine `reason`:
  - `traditionalCandidates.length === 0` → `"no_traditional_sources"`
  - `highConfidence.length === 0` → `"only_unverified_matches"`
  - otherwise → `"traditional_providers_failed"`
- Determine concise `lastError` (when `errors.length > 0`, join them; when `only_unverified_matches`, list matched provider names as unverified; when `no_traditional_sources`, `"Sin coincidencias en proveedores tradicionales"`).
- Only if `canQueryCustom` is true (movie, or serie with positive `season` and `episode`), invoke `deps.recordPendingReview ?? recordPendingReview` inside a `try/catch` that logs a `console.warn` on failure and never rethrows.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/services/tmdb-source-resolver.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add services/tmdb-source-resolver.service.ts tests/services/tmdb-source-resolver.test.ts
git commit -m "feat: record pending review when traditional sources fail before addon fallback"
```

---

### Task 3: Manager Integration, Auto-Resolve, Admin Actions & Runtime Failure Reporting

**Files:**
- Modify: `services/custom-source.manager.ts`
- Modify: `app/actions/custom-sources.ts`
- Modify: `components/PlayerView.tsx`
- Modify: `tests/services/custom-sources-actions.test.ts`

**Interfaces:**
- Consumes: `dismissPendingReview`, `listPendingReviews`, `markPendingReviewResolved`, `recordPendingReview`, `type ListPendingReviewsFilters`, `type PendingReviewRecord` from `./pending-review.store`
- Produces:
  - In `services/custom-source.manager.ts`:
    - `interface ReportPlaybackFailureInput { mediaType: MediaType; tmdbId: number; season?: number; episode?: number; mediaTitle?: string; mediaYear?: string; posterUrl?: string; errorMessage?: string; provider?: string }`
    - `listPendingReviewsForManager(token: string | null, filters?: ListPendingReviewsFilters, deps?: CustomSourceManagerDeps): Promise<{ items: PendingReviewRecord[] } | { error: string }>`
    - `dismissPendingReviewForManager(token: string | null, id: string, deps?: CustomSourceManagerDeps): Promise<{ dismissed: boolean } | { error: string }>`
    - `reportPlaybackFailureForUser(token: string | null, input: ReportPlaybackFailureInput, deps?: CustomSourceManagerDeps): Promise<{ recorded: boolean }>`
  - In `app/actions/custom-sources.ts`:
    - `listPendingReviewsAction(filters?: ListPendingReviewsFilters)`
    - `dismissPendingReviewAction(id: string)`
    - `reportPlaybackFailureAction(input: ReportPlaybackFailureInput)`

- [ ] **Step 1: Write failing tests in `tests/services/custom-sources-actions.test.ts`**

Cover:
1. Saving a custom source via `addCustomSourceForManager` automatically resolves an existing `pending_review_sources` row for the same `(mediaType, tmdbId, season, episode)` in the same SQLite DB (and does not resolve a different episode of the same series).
2. `listPendingReviewsForManager` and `dismissPendingReviewForManager` reject unauthenticated and non-admin callers (Review Focus #5), and work cleanly for admin callers.
3. `reportPlaybackFailureForUser` (Review Focus #3 & #5):
   - Rejects unauthenticated caller (`{ recorded: false }`).
   - Accepts authenticated non-admin viewer and records `reason: "playback_error"`.
   - Ignores `provider: "stremio:env-notorrent:1"` (`{ recorded: false }`).
   - Ignores series with missing/invalid `season` or `episode` (`{ recorded: false }`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/custom-sources-actions.test.ts`
Expected: FAIL with missing exports `listPendingReviewsForManager`, `dismissPendingReviewForManager`, `reportPlaybackFailureForUser`.

- [ ] **Step 3: Implement manager functions, server actions, and `PlayerView` hook**

- In `services/custom-source.manager.ts`:
  - Inside `addCustomSourceForManager`, after `upsertCustomSource(...)`, safely call `markPendingReviewResolved({ mediaType: input.mediaType, tmdbId: input.tmdbId, season: input.mediaType === "serie" ? input.season : 0, episode: input.mediaType === "serie" ? input.episode : 0 }, { db: deps.db })` inside `try/catch` (logging a warning if it ever fails).
  - Implement `listPendingReviewsForManager`, `dismissPendingReviewForManager`, and `reportPlaybackFailureForUser` (using `canManageCustomSources(token, deps)` checking `access.authenticated` for `reportPlaybackFailureForUser` and `access.allowed` for admin functions; skipping `stremio:` providers and validating target coordinates).
- In `app/actions/custom-sources.ts`:
  - Export `listPendingReviewsAction`, `dismissPendingReviewAction`, and `reportPlaybackFailureAction`.
- In `components/PlayerView.tsx`:
  - In `VideoPlayer`'s `onFatalError(message)`, check `previewTmdbId !== null`, `!activeStreamProvider?.startsWith("stremio:")`, `!moviePreview?.provider?.startsWith("stremio:")`, and for series `Boolean(previewCoords.season && previewCoords.episode)`; if valid, fire-and-forget `void reportPlaybackFailureAction(...)` with `.catch(() => undefined)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/services/custom-sources-actions.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add services/custom-source.manager.ts app/actions/custom-sources.ts components/PlayerView.tsx tests/services/custom-sources-actions.test.ts
git commit -m "feat: auto-resolve pending reviews on save and report non-addon playback errors"
```

---

### Task 4: `/fuentes` "Pendientes (N)" Tab UI

**Files:**
- Create: `components/fuentes/PendingReviewTab.tsx`
- Modify: `components/fuentes/CustomSourcesAdminClient.tsx`
- Modify: `app/fuentes/page.tsx`

**Interfaces:**
- Consumes: `PendingReviewRecord`, `PendingReviewReason` from `@/services/pending-review.store`; `dismissPendingReviewAction`, `listPendingReviewsAction` from `@/app/actions/custom-sources`
- Produces: `PendingReviewTab` component rendered inside `CustomSourcesAdminClient` and hydrated from `app/fuentes/page.tsx` (`initialPendingReviews`)

- [ ] **Step 1: Create `components/fuentes/PendingReviewTab.tsx`**

Implement a focused, mobile-friendly presentation component with:
- Props: `items: PendingReviewRecord[]`, `dismissingId: string | null`, `onAddSource: (item: PendingReviewRecord) => void`, `onDismiss: (item: PendingReviewRecord) => void`.
- Local search + `Todas | Películas | Series` filter pills.
- Reason badge mapping:
  - `no_traditional_sources` → `"Sin fuentes"` (red badge)
  - `only_unverified_matches` → `"Coincidencias similares"` (amber badge)
  - `traditional_providers_failed` → `"Proveedores fallaron"` (orange badge)
  - `playback_error` → `"Error de reproducción"` (rose badge)
- Cards displaying: poster (`next/image` with `/default-poster.svg` fallback), title + year, `T#E#` badge for series, reason badge, `×{failureCount}` attempt badge, formatted date (`es-ES`), truncated `lastError`, primary **Agregar fuente** button, **Ficha** link (`next/link`), and **Descartar** button.
- Clean empty state when `items.length === 0` vs filtered empty state.

- [ ] **Step 2: Wire `app/fuentes/page.tsx` and `components/fuentes/CustomSourcesAdminClient.tsx`**

- In `app/fuentes/page.tsx`:
  - Call `const initialPendingReviews = listPendingReviews();`.
  - Allow `?tab=pending` in `initialTab`.
  - Pass `initialPendingReviews` to `<CustomSourcesAdminClient />`.
- In `components/fuentes/CustomSourcesAdminClient.tsx`:
  - Expand `initialTab` and `activeTab` to `"editor" | "library" | "pending"`.
  - Add `pendingReviews` state initialized from `initialPendingReviews` and `dismissingPendingId` state.
  - Update top tab bar to 3 tabs (`grid-cols-3 sm:inline-flex`): **Agregar / Editar**, **Biblioteca ({library.length})**, and **Pendientes ({pendingReviews.length})** with a highlighted count pill when `pendingReviews.length > 0`.
  - Add `refreshPendingReviews` (`listPendingReviewsAction({})`) and call it inside `saveSourceInput` alongside `refreshGlobalLibrary()` so auto-resolved items vanish immediately from the Pending count & list.
  - Add `handleDismissPending` calling `dismissPendingReviewAction(item.id)` and removing the item from `pendingReviews`.
  - Render `<PendingReviewTab />` when `activeTab === "pending"`, passing `onAddSource` wired to `handleSelectTmdbTarget(item.mediaType, item.tmdbId, item.mediaType === "serie" ? item.season : undefined, item.mediaType === "serie" ? item.episode : undefined)`.

- [ ] **Step 3: Run type-check, lint on touched files, and full test suite**

Run:
1. `npx tsc --noEmit`
2. `npx eslint services/pending-review.store.ts services/tmdb-source-resolver.service.ts services/custom-source.manager.ts app/actions/custom-sources.ts app/fuentes/page.tsx components/fuentes/PendingReviewTab.tsx components/fuentes/CustomSourcesAdminClient.tsx components/PlayerView.tsx tests/services/pending-review.store.test.ts tests/services/tmdb-source-resolver.test.ts tests/services/custom-sources-actions.test.ts`
3. `npm test`

Expected: `tsc` exits 0, `eslint` exits 0 with 0 errors, `npm test` passes 100% of test files.

- [ ] **Step 4: Commit**

```bash
git add components/fuentes/PendingReviewTab.tsx components/fuentes/CustomSourcesAdminClient.tsx app/fuentes/page.tsx
git commit -m "feat: add Pendientes tab to /fuentes admin workspace"
```
