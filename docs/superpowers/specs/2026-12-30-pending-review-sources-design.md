# Pending Review Sources — Short Design

Date: 2026-12-30

## Intent & Why

Automatically capture movies and TV episodes that fail to resolve through **traditional providers** (or have no verified traditional match — e.g. zero results or only similar/unverified matches) into a persistent SQLite review queue surfaced inside `/fuentes`. Stremio addons are treated strictly as a fallback and **ignored** when deciding whether a title needs manual review, so the admin has an accurate backlog of titles missing reliable links.

## Goals

- Persist failed/missing playback targets in SQLite (`data/movies.db`) deduplicated by `(media_type, tmdb_id, season, episode)`.
- Record automatically during `resolveTmdbStream` (covering both **Web** and **Smart TV**) whenever **neither a custom source nor any verified traditional provider** produces a playable stream — even if a Stremio addon later acts as fallback.
- Classify the failure clearly (`no_traditional_sources`, `only_unverified_matches`, `traditional_providers_failed`, `playback_error`) along with `last_error`, `failure_count`, `first_failed_at`, `last_failed_at`, and TMDB metadata (`media_title`, `media_year`, `poster_url`).
- Surface pending items in a new **Pendientes (N)** tab inside `/fuentes`, with search, movie/series filter, one-click **Agregar fuente** (preloads the exact title/season/episode into the editor tab), and manual **Descartar**.
- Auto-resolve a pending item as soon as a custom source is saved for that `(media_type, tmdb_id, season, episode)`.

## Non-Goals & Anti-Goals

- Do not record failures coming from Stremio addons (`stremio:*`).
- Do not let a DB write error break or slow down playback resolution (recording must be synchronous, lightweight, and fail-safe).
- Do not reopen explicitly `dismissed` items on subsequent failed plays (only `resolved` items reopen if their custom source later fails and traditional providers also fail).
- Do not expose pending review data or mutation actions to unauthenticated or non-admin users.

## Constraints

- Reuse the existing SQLite database (`data/movies.db`) via a dedicated store module (`services/pending-review.store.ts`) following `AGENTS.md` (SRP, strict TypeScript, no `any`).
- Keep `/fuentes` responsive on mobile and desktop.
- No new dependencies.

## Approaches Considered

1. **Selected — SQLite `pending_review_sources` table + server-side capture in `resolveTmdbStream` + `/fuentes` tab:**
   - Captures failures from both Web and Smart TV in one place, right before the Stremio addon fallback.
   - Zero extra network calls on the hot path; also supports a lightweight authenticated client report if a traditional/custom stream fails fatally in `VideoPlayer` (`onFatalError`, ignoring `stremio:*`).
2. **Manual "Reportar" button only:** Rejected — misses failures when users (or Smart TV) hit dead/missing titles without clicking report.
3. **Log-only or separate JSON file:** Rejected — harder to deduplicate, query, filter, and auto-resolve atomically alongside `custom_sources`.

## Data Model (`pending_review_sources`)

```sql
CREATE TABLE IF NOT EXISTS pending_review_sources (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'serie')),
  tmdb_id INTEGER NOT NULL,
  season INTEGER NOT NULL DEFAULT 0,
  episode INTEGER NOT NULL DEFAULT 0,
  media_title TEXT NOT NULL DEFAULT '',
  media_year TEXT NOT NULL DEFAULT '',
  poster_url TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT 'no_traditional_sources',
  last_error TEXT NOT NULL DEFAULT '',
  failure_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved', 'dismissed')),
  first_failed_at INTEGER NOT NULL,
  last_failed_at INTEGER NOT NULL,
  resolved_at INTEGER,
  UNIQUE(media_type, tmdb_id, season, episode)
);
```

## Trigger & Lifecycle Rules

1. **Priority #1 (Custom source succeeds):** returns immediately — nothing recorded.
2. **Priority #2 (Verified traditional provider succeeds):** returns immediately — nothing recorded.
3. **Before Stremio fallback (no custom source & no verified traditional provider succeeded):**
   - Determine `reason`:
     - `no_traditional_sources`: zero traditional candidates found.
     - `only_unverified_matches`: traditional candidates exist, but none passed `high` confidence (only similar/unverified matches).
     - `traditional_providers_failed`: verified traditional candidates existed, but all failed/timed out.
   - Upsert into `pending_review_sources`:
     - New row → `status = 'pending'`, `failure_count = 1`.
     - Existing `pending` row → increments `failure_count`, updates `reason`, `last_error`, `last_failed_at`, and fills missing metadata.
     - Existing `resolved` row → reopens to `status = 'pending'`, increments `failure_count`, clears `resolved_at`.
     - Existing `dismissed` row → keeps `status = 'dismissed'` (updates `last_failed_at` / `failure_count` without spamming the pending queue).
4. **Runtime player fatal error (Web `PlayerView.onFatalError`):**
   - Ignored if `activeStreamProvider?.startsWith("stremio:")` or no `tmdbId`.
   - Otherwise calls a lightweight server action (`reportPlaybackFailureAction`) to record `reason = 'playback_error'` only when the request has a valid TMDB target.
5. **Resolution:**
   - Saving a custom source via `addCustomSourceForManager` automatically marks any matching `(media_type, tmdb_id, season, episode)` row as `status = 'resolved'` (`resolved_at = now`).
   - Clicking **Descartar** in `/fuentes` marks `status = 'dismissed'`.
   - Clicking **Eliminar** (or limpiar) is optional; **Descartar** suffices for clean backlog management.

## UI in `/fuentes`

- Top mode switcher gains a 3rd tab: **Agregar / Editar** | **Biblioteca (M)** | **Pendientes (N)** (supports `?tab=pending`).
- Each pending card shows: poster, title + year, type badge (Película / Serie + `T# · E#`), reason badge (`Sin fuentes`, `Solo coincidencias similares`, `Proveedores fallaron`, `Error de reproducción`), `failure_count` (`×3`), relative/date timestamp, short `last_error`, and two buttons:
  - **Agregar fuente** → loads that TMDB title (and exact season/episode for series) into the **Agregar / Editar** tab.
  - **Descartar** → marks it `dismissed` and removes it from the active list.
