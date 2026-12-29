# TMDB Matching Accuracy & Stream Cache Isolation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate wrong-title auto-playback and noisy alternate sources in the TMDB unified catalog by enforcing strict external ID / year validation, verifying yearless exact matches via `getDetail`, pulling English alternative titles from TMDB, and isolating stream/source caches.

**Architecture:** Extend `poseidonhd` `GetAll` to surface `tmdbId`/`originalTitle` in `context`, extend `tmdb.service.ts` to extract English `alternativeTitles` via `append_to_response=external_ids,translations`, tighten `classifyProviderMatch` and `scoreTitleMatch` in `cross-provider.service.ts`, add parallel `getDetail` verification + `v2:` cache keys in `tmdb-source-resolver.service.ts`, and scope stream caching in `minio.service.ts` / `stream-cache.service.ts` / `cached-driver.decorator.ts` by `providerId` and episode coordinates.

**Tech Stack:** Next.js App Router, TypeScript (`strict`), Node native test runner (`node --import ./tests/register.mjs --test`), SQLite (`better-sqlite3`), MinIO SDK.

**Spec:** `docs/superpowers/specs/2026-12-29-tmdb-matching-accuracy-design.md`

## Global Constraints

- Follow `AGENTS.md`: TypeScript `strict` with zero `any` and zero `@ts-ignore`; Strategy pattern untouched (provider-specific logic stays inside `strategies/<provider>/`).
- Do not modify `strategies/types.ts` or `types/movie.ts` interfaces; use the existing `MediaItem.context` record.
- No new npm dependencies.
- All unit tests use mocked `fetch` / mocked `MovieDriver` / in-memory SQLite; no live network requests in `npm test`.
- Keep Web UI layout untouched; this plan only modifies matching, TMDB metadata, `poseidonhd` metadata mapping, and stream/source caching.
- Run `npx tsc --noEmit`, targeted tests, and full `npm test` + `npm run lint` before final completion.

## Review Focus

1. **Numeric vs string `tmdbId` and mixed-case `imdbId` mismatches:** `target.tmdbId = 1620334` compared against `candidate.context.tmdbId = "399173"` or `imdbId = "TT99999999"` must immediately return `rejected` (`id_mismatch`), never falling through to title matching (pinned in Task 3).
2. **Short titles contained inside unrelated titles:** `"La venganza"` must score `< 0.72` (rejected) against `"Bambi: La venganza"`, `"Sisu: Camino a la venganza"`, and `"La venganza del Charro Negro"`, while legitimate near-exact variants still match (pinned in Task 3).
3. **Missing, empty, or duplicate TMDB `translations` entries:** Movies/series whose `translations` array is absent, lacks `en`, or duplicates `title`/`originalTitle` must cleanly omit `alternativeTitles` without throwing or issuing duplicate search queries (pinned in Task 2).
4. **Failing or hanging `getDetail` during `title_unverified` verification:** A provider whose `getDetail` throws or exceeds the `4_000 ms` timeout must degrade gracefully to `medium` (`title_unverified`) without aborting `resolveTmdbSources` for other providers (pinned in Task 4).
5. **Cross-provider slug collisions and `#sN-eM` episode hash collisions in stream cache:** Two providers sharing `/pelicula/revenge-2026` (`gnula` vs `pelis182`) and two episodes `#s1-e1` vs `#s1-e2` must never return each other's cached stream (pinned in Task 5).

---

### Task 1: Expose `tmdbId` and `originalTitle` in `poseidonhd` `GetAll`

**Files:**
- Modify: `strategies/poseidonhd/get-all.operation.ts:121-139`
- Test: `tests/strategies/poseidonhd/poseidonhd.test.ts`

**Interfaces:**
- Consumes: `PoseidonListItem` (`TMDbId?: number | string`, `titles?: { name?: string; original?: { name?: string } }`)
- Produces: `MediaItem.context` on `poseidonhd` `GetAll` items containing `{ provider: "poseidonhd", tmdbId?: string, originalTitle?: string }`

- [ ] **Step 1: Write the failing test**

Add a test in `tests/strategies/poseidonhd/poseidonhd.test.ts` verifying that `GetAll.operation` populates `context.provider = "poseidonhd"`, `context.tmdbId = "1620334"`, and `context.originalTitle = "Zemsta"` when present (and omits `originalTitle` when identical to `title` or absent):

```ts
it("GetAll populates context.tmdbId and context.originalTitle when available", async () => {
  const fakeFetch: typeof fetch = async () =>
    new Response(
      wrapNextData({
        pages: 1,
        movies: [
          {
            TMDbId: 1620334,
            titles: { name: "La venganza", original: { name: "Zemsta" } },
            images: { poster: "https://image.tmdb.org/t/p/w342/z.jpg" },
            url: { slug: "movies/1620334/la-venganza" },
          },
          {
            TMDbId: 399173,
            titles: { name: "La venganza", original: { name: "La venganza" } },
            url: { slug: "movies/399173/la-venganza" },
          },
        ],
      }),
      { status: 200 },
    );

  const strategy = new GetAll({ fetchFn: fakeFetch });
  const result = await strategy.operation("La venganza", undefined, 1);

  assert.ok(result);
  assert.equal(result.movies[0]?.context?.provider, "poseidonhd");
  assert.equal(result.movies[0]?.context?.tmdbId, "1620334");
  assert.equal(result.movies[0]?.context?.originalTitle, "Zemsta");
  assert.equal(result.movies[1]?.context?.tmdbId, "399173");
  assert.equal(result.movies[1]?.context?.originalTitle, undefined);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/poseidonhd/poseidonhd.test.ts`
Expected: FAIL because `result.movies[0]?.context` is `undefined`.

- [ ] **Step 3: Populate `context` in `mapListItem` in `strategies/poseidonhd/get-all.operation.ts`**

Update `mapListItem(item: PoseidonListItem, isSeriesRoute: boolean): MediaItem | null` to include `context: { provider: POSEIDONHD_PROVIDER_ID, ...(tmdbId ? { tmdbId } : {}), ...(originalTitle && originalTitle.toLowerCase() !== title.toLowerCase() ? { originalTitle } : {}) }`, where `tmdbId = item.TMDbId !== undefined ? String(item.TMDbId).trim() : undefined`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/poseidonhd/poseidonhd.test.ts`
Expected: PASS (all PoseidonHD tests pass).

- [ ] **Step 5: Commit**

```bash
git add strategies/poseidonhd/get-all.operation.ts tests/strategies/poseidonhd/poseidonhd.test.ts
git commit -m "feat(poseidonhd): expose tmdbId and originalTitle in search context"
```

---

### Task 2: Extract English `alternativeTitles` from TMDB `translations`

**Files:**
- Modify: `services/tmdb.service.ts:62-92, 310-395`
- Test: `tests/services/tmdb.service.test.ts`

**Interfaces:**
- Consumes: TMDB `/movie/{id}` and `/tv/{id}` responses with `append_to_response=external_ids,translations`
- Produces: `detail.context.alternativeTitles?: string[]` (deduplicated non-empty English title(s) differing from `title` and `originalTitle`)

- [ ] **Step 1: Write the failing test**

Add two tests in `tests/services/tmdb.service.test.ts`:
1. Verifies `getTmdbDetail` sends `append_to_response=external_ids,translations`, extracts `en-US` title `"Revenge"` for movie `"La venganza"` (`original_title: "Zemsta"`) into `detail.context?.alternativeTitles = ["Revenge"]`, and falls back to any `iso_639_1 === "en"` entry if `US` is absent (also works with `data.name` for TV).
2. Review Focus #3: verifies missing `translations`, empty `data.title`, or an English title equal to `title` / `originalTitle` results in `detail.context?.alternativeTitles === undefined` without throwing.

```ts
it("extracts English alternativeTitles from TMDB translations without extra requests", async () => {
  const seenUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    seenUrls.push(String(input));
    return new Response(
      JSON.stringify({
        id: 1620334,
        title: "La venganza",
        original_title: "Zemsta",
        overview: "Una mujer y la examante...",
        release_date: "2026-04-01",
        external_ids: { imdb_id: "tt39384188" },
        translations: {
          translations: [
            { iso_639_1: "fr", iso_3166_1: "FR", data: { title: "La Vengeance" } },
            { iso_639_1: "en", iso_3166_1: "GB", data: { title: "Payback" } },
            { iso_639_1: "en", iso_3166_1: "US", data: { title: "Revenge" } },
          ],
        },
      }),
      { status: 200 },
    );
  };

  const detail = await getTmdbDetail("movie", 1620334, { fetchFn: mockFetch, token: "fake" });
  assert.equal(seenUrls.length, 1);
  assert.ok(seenUrls[0].includes("append_to_response=external_ids%2Ctranslations"));
  assert.deepEqual(detail.context?.alternativeTitles, ["Revenge"]);
});

it("omits alternativeTitles cleanly when translations are missing, empty, or duplicate", async () => {
  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        id: 550,
        title: "El club de la pelea",
        original_title: "Fight Club",
        overview: "Sinopsis",
        release_date: "1999-10-15",
        translations: {
          translations: [
            { iso_639_1: "en", iso_3166_1: "US", data: { title: "Fight Club" } },
            { iso_639_1: "en", iso_3166_1: "GB", data: { title: "   " } },
          ],
        },
      }),
      { status: 200 },
    );

  const detail = await getTmdbDetail("movie", 550, { fetchFn: mockFetch, token: "fake" });
  assert.equal(detail.context?.alternativeTitles, undefined);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/tmdb.service.test.ts`
Expected: FAIL because `append_to_response` only contains `external_ids` and `alternativeTitles` is `undefined`.

- [ ] **Step 3: Implement `extractAlternativeTitles` and update `getTmdbDetail` in `services/tmdb.service.ts`**

Add typed `TmdbTranslationEntry` (`iso_639_1?: string; iso_3166_1?: string; data?: { title?: string; name?: string }`) to `TmdbDetailResponse`, change `append_to_response` to `"external_ids,translations"`, add helper `extractAlternativeTitles(translations, title, originalTitle): string[]` prioritizing `en-US` over other `en` entries and deduplicating case-insensitively against `title` and `originalTitle`, and attach `...(alternativeTitles.length > 0 ? { alternativeTitles } : {})` to `detail.context`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/tmdb.service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/tmdb.service.ts tests/services/tmdb.service.test.ts
git commit -m "feat(tmdb): extract English alternativeTitles from detail translations"
```

---

### Task 3: Harden `classifyProviderMatch`, `scoreTitleMatch`, and Match Ranking

**Files:**
- Modify: `services/cross-provider.service.ts:86-290, 415-520`
- Test: `tests/services/cross-provider-matching.test.ts`
- Test: `tests/services/cross-provider.service.test.ts`

**Interfaces:**
- Consumes: `candidate.context?.tmdbId`, `candidate.context?.imdbId`, `candidate.context?.originalTitle` (from Task 1), `target.alternativeTitles?: string[]` (from Task 2)
- Produces:
  - `MatchReason` extended with `"id_mismatch" | "title_unverified"`
  - `classifyProviderMatch(target: { title: string; originalTitle?: string; alternativeTitles?: string[]; year?: string | number; type?: MediaType; imdbId?: string; tmdbId?: string | number }, candidate: { title: string; year?: string | number; type?: MediaType; context?: Record<string, unknown> | null }): MatchClassification`
  - `getMatchPriority(match: { confidence?: MatchConfidence; matchReason?: MatchReason }): number` (exported for Task 4's `mergeMatchMaps`)
  - `FindAlternateProvidersInput.alternativeTitles?: string[]`

- [ ] **Step 1: Write the failing tests**

Update `tests/services/cross-provider-matching.test.ts` to cover:
1. Review Focus #1: `tmdbId` mismatch (`1620334` vs `"399173"`) and `imdbId` mismatch (`"tt39384188"` vs `"TT99999999"`) immediately return `{ confidence: "rejected", reason: "id_mismatch", score: 0 }` even with identical title and year.
2. Exact title with missing candidate `year` when `target.year` is present returns `{ confidence: "medium", reason: "title_unverified", score: 0.9 }` (never `"high"`).
3. Matching via `target.alternativeTitles: ["Revenge"]` with year `2026` returns `{ confidence: "high", reason: "title_year", score: 1 }`.
4. Matching via `candidate.context.originalTitle` works as an exact title candidate.
5. Review Focus #2: `"La venganza"` (2026) rejects `"Bambi: La venganza"` (2025), `"Sisu: Camino a la venganza"` (2025), and `"La venganza del Charro Negro"` (2026) with `confidence: "rejected"`, while `"Jumanji: Bienvenidos a la jungla"` vs `"Jumanji: En la jungla"` still scores `>= 0.72` (`medium`) or similar near-exact variant passes.
6. In `findAlternateProviders`: when `poseidonhd` returns `[ph-399173, ph-726897, ph-1620334]` all titled `"La venganza"` with `year: ""`, only `ph-1620334` is selected with `confidence: "high", matchReason: "tmdb_id"`; and `tmdb_id` outranks `title_year`.

```ts
it("rejects mismatched tmdbId or imdbId even when title and year match", () => {
  const wrongTmdb = classifyProviderMatch(
    { title: "La venganza", year: "2026", type: "movie", tmdbId: 1620334 },
    { title: "La venganza", year: "2026", type: "movie", context: { tmdbId: "399173" } },
  );
  assert.equal(wrongTmdb.confidence, "rejected");
  assert.equal(wrongTmdb.reason, "id_mismatch");

  const wrongImdb = classifyProviderMatch(
    { title: "La venganza", year: "2026", type: "movie", imdbId: "tt39384188" },
    { title: "La venganza", year: "2026", type: "movie", context: { imdbId: "TT99999999" } },
  );
  assert.equal(wrongImdb.confidence, "rejected");
  assert.equal(wrongImdb.reason, "id_mismatch");
});

it("demotes exact title without candidate year to medium title_unverified when target has year", () => {
  const res = classifyProviderMatch(
    { title: "Harry Potter", year: "2026", type: "serie", tmdbId: 224377 },
    { title: "Harry Potter", year: "", type: "serie" },
  );
  assert.equal(res.confidence, "medium");
  assert.equal(res.reason, "title_unverified");
});

it("matches alternativeTitles (English) with confirmed year as high", () => {
  const res = classifyProviderMatch(
    {
      title: "La venganza",
      originalTitle: "Zemsta",
      alternativeTitles: ["Revenge"],
      year: "2026",
      type: "movie",
    },
    { title: "Revenge", year: "2026", type: "movie" },
  );
  assert.equal(res.confidence, "high");
  assert.equal(res.reason, "title_year");
});

it("rejects unrelated titles that merely contain a short query substring", () => {
  for (const [title, year] of [
    ["Bambi: La venganza", "2025"],
    ["Sisu: Camino a la venganza", "2025"],
    ["La venganza del Charro Negro", "2026"],
  ] as const) {
    const res = classifyProviderMatch(
      { title: "La venganza", originalTitle: "Zemsta", year: "2026", type: "movie" },
      { title, year, type: "movie" },
    );
    assert.equal(res.confidence, "rejected", `Expected rejection for "${title}"`);
  }
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import ./tests/register.mjs --test tests/services/cross-provider-matching.test.ts tests/services/cross-provider.service.test.ts`
Expected: FAIL on the 4 new cases (`id_mismatch`, `title_unverified`, `alternativeTitles`, and substring rejection).

- [ ] **Step 3: Implement strict classification, symmetric `scoreTitleMatch`, and `getMatchPriority` in `services/cross-provider.service.ts`**

1. Extend `MatchReason` with `"id_mismatch" | "title_unverified"` and add `alternativeTitles?: string[]` to `FindAlternateProvidersInput` and `classifyProviderMatch`'s `target`.
2. In `classifyProviderMatch`:
   - Reject immediately (`id_mismatch`) if both `targetImdb` and `candidateImdb` exist and differ, OR if both `targetTmdb` and `candidateTmdb` exist and differ.
   - Return `high` (`imdb_id` / `tmdb_id`) when either ID matches.
   - Build target titles from `[target.title, target.originalTitle, ...(target.alternativeTitles ?? [])]` and candidate titles from `[candidate.title, readString(candidate.context?.originalTitle)]`.
   - For `exactMatch`: return `high` (`title_year`, score `1`) ONLY if `targetYear === undefined` OR (`candidateYear !== undefined && Math.abs(targetYear - candidateYear) <= 1`); otherwise return `medium` (`title_unverified`, score `0.9`).
   - Use `MEDIUM_MATCH_MIN_SCORE = 0.72` for `fuzzy`.
3. In `scoreTitleMatch(queryTitle, candidateTitle)`:
   - Keep `normQuery === normCandidate -> 1`.
   - Compute `queryTokens` and `candidateTokens`, `overlap`, `jaccard`, `precision = overlap / candidateTokens.size`, `recall = overlap / queryTokens.size`, `f1 = overlap > 0 ? (2 * precision * recall) / (precision + recall) : 0`.
   - Only grant word-boundary containment floor (`0.8`) when `Math.min(queryTokens.size, candidateTokens.size) / Math.max(queryTokens.size, candidateTokens.size) >= 0.7` (keeps `"Legends of Tomorrow"` vs `"DC's Legends of Tomorrow"` passing `>= 0.8` in existing tests while rejecting `"La venganza"` vs `"La venganza del Charro Negro"` or `"Bambi: La venganza"`).
   - Otherwise compute `blended = Math.max(jaccard, f1 * 0.9)` and return `blended >= MIN_TITLE_MATCH_SCORE ? Number(blended.toFixed(3)) : 0` (keeping `MIN_TITLE_MATCH_SCORE = 0.6` for non-strict legacy callers while `classifyProviderMatch` enforces `MEDIUM_MATCH_MIN_SCORE = 0.72`).
4. Export `getMatchPriority(match)` returning `3` (`imdb_id`/`tmdb_id`), `2` (`title_year`), `1` (`title_unverified`), `0` (`fuzzy`/other) and use `(priority, score)` tuple comparison inside `findAlternateProviders` (also pass `alternativeTitles` and include `alternativeTitles !== undefined` in `strictMode`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/services/cross-provider-matching.test.ts tests/services/cross-provider.service.test.ts`
Expected: PASS (both new tests and all pre-existing assertions in `cross-provider.service.test.ts`, including `"Legends of Tomorrow"` and `"Jumanji: Bienvenidos a la jungla"`).

- [ ] **Step 5: Commit**

```bash
git add services/cross-provider.service.ts tests/services/cross-provider-matching.test.ts tests/services/cross-provider.service.test.ts
git commit -m "fix(matching): enforce ID mismatch rejection, require year for high confidence, and harden fuzzy scoring"
```

---

### Task 4: Add `getDetail` Verification, `alternativeTitles` Queries, and `v2:` Cache Versioning

**Files:**
- Modify: `services/tmdb-source-resolver.service.ts`
- Modify: `app/actions/movie.ts:175-205` (forward `alternativeTitles` when present)
- Test: `tests/services/tmdb-source-resolver.test.ts`

**Interfaces:**
- Consumes: `classifyProviderMatch`, `getMatchPriority`, `FindAlternateProvidersInput.alternativeTitles` (from Task 3); `detail.context.alternativeTitles` (from Task 2)
- Produces:
  - `TMDB_SOURCE_CACHE_VERSION = "v2"` (canonical key `v2:${type}:${tmdbId}`)
  - `ResolveTmdbSourcesTarget.alternativeTitles?: string[]`
  - `TmdbResolverDeps.detailVerifyTimeoutMs?: number` (defaults to `4_000`)
  - `buildSearchQueries(target: { title: string; originalTitle?: string; alternativeTitles?: string[] }): string[]`

- [ ] **Step 1: Write the failing tests**

Add tests in `tests/services/tmdb-source-resolver.test.ts`:
1. Full `La venganza` (`movie:1620334`, 2026, `originalTitle: "Zemsta"`, `alternativeTitles: ["Revenge"]`) end-to-end mocked scenario:
   - `poseidonhd` returns 3 `"La venganza"` items with `year: ""` and `tmdbId: "399173"`, `"726897"`, `"1620334"` → selects `ph-1620334` as `high` (`tmdb_id`).
   - `gnula` returns `"Revenge"` (2026) on search `"Revenge"` and `"La venganza del Charro Negro"` (2026) on `"La venganza"` → selects `"Revenge"` as `high` (`title_year`), rejects `"Charro Negro"`.
   - `peliplayhd` returns `"Bambi: La venganza"` (2025) → rejected.
   - Cache key written to `cache.set` starts with `"v2:movie:1620334"`.
2. `title_unverified` verified via `getDetail`:
   - Provider A (`seriesflix`) returns exact title with `year: ""`; its `getDetail` returns `year: "2024"` (matches target `2024`) → promoted to `high` (`title_year`) with `year: "2024"`.
   - Provider B (`lacartoons`) returns exact title with `year: ""`; its `getDetail` returns `year: "2007"` (contradicts target `2024`) → **discarded** from returned sources.
3. Review Focus #4: Provider C returns `title_unverified` and its `getDetail` hangs past `detailVerifyTimeoutMs: 50` (or rejects) → stays in results as `medium` (`title_unverified`) without failing other providers.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/services/tmdb-source-resolver.test.ts`
Expected: FAIL because `v2:` prefix, `alternativeTitles` query generation, `getMatchPriority` merge, and `getDetail` verification are not yet implemented.

- [ ] **Step 3: Implement `v2:` cache key, `alternativeTitles` queries, priority merge, and parallel `getDetail` verification**

In `services/tmdb-source-resolver.service.ts`:
1. Export `TMDB_SOURCE_CACHE_VERSION = "v2"` and update `toCanonicalKey(type, tmdbId)` to return `${TMDB_SOURCE_CACHE_VERSION}:${type}:${tmdbId}`.
2. Update `buildSearchQueries` to include `target.title`, `target.originalTitle`, `target.alternativeTitles?.[0]`, and short prefix before `:` (if distinct and length `>= 3`).
3. Update `mergeMatchMaps` to rank by `getMatchPriority(match)` first, then `match.score`.
4. Add `verifyUnverifiedMatches(byProvider, target, deps)`:
   - Select entries in `byProvider` where `confidence === "medium" && matchReason === "title_unverified"`.
   - Run `withTimeout(driver.getDetail(match.link), deps.detailVerifyTimeoutMs ?? 4_000, new Error("Timeout verifying detail"))` in parallel via `Promise.allSettled`.
   - If `detail` is returned, re-run `classifyProviderMatch(target, { title: detail.title || match.title, year: detail.year ?? match.year ?? undefined, type: detail.type ?? target.type, context: { ...match.context, ...detail.context } })`.
   - If `rejected` → `byProvider.delete(provider)`.
   - If `high` → replace entry with promoted `confidence`, `matchReason`, `score`, updated `year: detail.year || match.year`, and merged `context`.
   - If `getDetail` rejects, times out, or remains `medium` → keep original `medium` (`title_unverified`) entry untouched.
5. In `resolveTmdbStream`, forward `alternativeTitles: detail.context?.alternativeTitles as string[] | undefined` to `resolveTmdbSources`.
6. In `app/actions/movie.ts` (`findAlternateProvidersAction`), forward `alternativeTitles: input.alternativeTitles` to `resolveTmdbSources`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/services/tmdb-source-resolver.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/tmdb-source-resolver.service.ts app/actions/movie.ts tests/services/tmdb-source-resolver.test.ts
git commit -m "feat(tmdb-resolver): verify yearless matches via getDetail, search English titles, and bump cache key to v2"
```

---

### Task 5: Isolate Stream Cache by `providerId` and Preserve Episode Coordinates

**Files:**
- Modify: `services/minio.service.ts:43-80`
- Modify: `services/stream-cache.service.ts:15-190`
- Modify: `drivers/cached-driver.decorator.ts:130-137`
- Test: `tests/drivers/cached-driver.decorator.test.ts`

**Interfaces:**
- Consumes: `get`, `upsert`, `remove` from `services/movie.store.ts`
- Produces:
  - `normalizeMoviePath(rawPath: string): string` preserving `#s(\d+)-e(\d+)` as `/s$1-e$2`
  - `buildScopedStreamPath(path: string, providerId?: string): string` (exported from `services/stream-cache.service.ts`)
  - `CachedDriverDecorator.getUrl(path: string, options?: GetUrlOptions): Promise<Url>` passing episode-aware path + `this.id` to `resolveCachedStream`

- [ ] **Step 1: Write the failing tests**

Add tests in `tests/drivers/cached-driver.decorator.test.ts` (and verify no live MinIO is needed by testing `normalizeMoviePath`, `buildScopedStreamPath`, and `CachedDriverDecorator.getUrl` with SQLite store entries):
1. `normalizeMoviePath("/serie/ph-1--show#s1-e2")` returns `"serie/ph-1--show/s1-e2"` and differs from `"#s1-e1"` (`"serie/ph-1--show/s1-e1"`), while non-episode hashes are still stripped.
2. `buildScopedStreamPath("/pelicula/revenge-2026", "gnula")` returns `"gnula/pelicula/revenge-2026"` and differs from `"pelis182/pelicula/revenge-2026"`.
3. Review Focus #5: Storing `movieUrl: "/api/video/m3u8?path=gnula%2Fpelicula%2Frevenge-2026"` under `"gnula"` for `"/pelicula/revenge-2026"` does **not** leak into `CachedDriverDecorator(pelis182Driver).getUrl("/pelicula/revenge-2026")`, which calls `pelis182Driver.getUrl` instead.
4. Review Focus #5: Storing `movieUrl` under `"test-ep-provider"` for `"/serie/show#s1-e1"` does **not** return episode 1's cached stream when requesting `"/serie/show#s1-e2"` (or `path: "/serie/show"` with `options: { season: 1, episode: 2 }`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/drivers/cached-driver.decorator.test.ts`
Expected: FAIL because `normalizeMoviePath` strips `#s1-e2`, `buildScopedStreamPath` does not exist, and `CachedDriverDecorator.getUrl` calls `resolveCachedStream(path)` without `this.id`.

- [ ] **Step 3: Implement episode-preserving normalization and provider-scoped stream caching**

1. In `services/minio.service.ts` (`normalizeMoviePath`): before stripping `#`, match `/#s(\d+)-e(\d+)\b/i`; strip query/hash/domain/slashes/`.m3u8`; if episode coords matched and cleaned path doesn't already end with `/s${season}-e${episode}`, append `/s${season}-e${episode}`.
2. In `services/stream-cache.service.ts`:
   - Export `buildScopedStreamPath(path: string, providerId?: string): string`: computes `cleanPath = normalizeMoviePath(path)`. If `!cleanPath`, returns `""`. If `providerId` is non-empty and `cleanPath` does not already start with `${providerId}/`, returns `${providerId}/${cleanPath}`.
   - Use `minioPath = buildScopedStreamPath(path, providerId)` in `resolveCachedStream`, `persistUpstreamManifest`, and `persistManifestContent` (for MinIO `hasManifest` / `saveManifest` / `saveManifestFromUpstream`).
   - In `resolveCachedStream(path, providerId)`: when `providerId` is passed, query ONLY `get(providerId, cleanPath)` (or `get(providerId, path)` when `!hasEpisodeCoords` and `cleanPath === normalizeMoviePath(path)` — specifically key by `cleanPath` so `#s1-e1` and `#s1-e2` use distinct SQLite keys `/serie/show/s1-e1` vs `/serie/show/s1-e2` instead of collapsing via `movie.store.ts`'s `normalizeKey` which strips `#`!). Never call `getAny` when `providerId` is provided.
   - In `persistStreamUrl`, `persistManifestContent`, `persistUpstreamManifest`: store under `cleanPath` (which preserves `/sN-eM`) when `cleanPath` contains `/s\d+-e\d+$`, avoiding overwriting the base series key.
3. In `drivers/cached-driver.decorator.ts` (`getUrl`):
   - Compute `cachePath`: if `path` does not contain `#s\d+-e\d+` and both `options?.season` and `options?.episode` are positive integers, append `#s${season}-e${episode}` to `cachePath`.
   - Pass `this.id` into `resolveCachedStream(cachePath, this.id)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/drivers/cached-driver.decorator.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add services/minio.service.ts services/stream-cache.service.ts drivers/cached-driver.decorator.ts tests/drivers/cached-driver.decorator.test.ts
git commit -m "fix(cache): isolate stream cache by provider and preserve episode coordinates"
```

---

### Final Verification

- [ ] Run TypeScript type-check: `npx tsc --noEmit` (Expected: exit code `0`, 0 errors).
- [ ] Run full unit test suite: `npm test` (Expected: all tests pass).
- [ ] Run linter: `npm run lint` (Expected: exit code `0`).
- [ ] Re-run live verification trace against `pelicula/tmdb--1620334` (`La venganza`) to confirm `poseidonhd` resolves `ph-1620334--la-venganza` (`tmdb_id`), `gnula` resolves `Revenge (2026)` (`title_year`), and unrelated titles (`Bambi: La venganza`, `Sisu`, `Charro Negro`) are rejected.
