# GitHub IPTV Discovery & Auto-Clean CLI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `npm run live:discover`, an OCP-compliant GitHub IPTV playlist discovery CLI that finds recently updated `.m3u`/`.m3u8` lists on GitHub, merges/deduplicates channels, and cleans them automatically via the existing `lib/live-tv/` core in both local dev and production Docker.

**Architecture:** Add `lib/live-tv/discovery/` with `PlaylistDiscoveryStrategy`, `GitHubRepoDiscovery` (recency-sorted `/search/repositories` -> `/git/trees` -> `raw.githubusercontent.com`), `GitHubCodeDiscovery` (auto-enabled when `GITHUB_TOKEN`/`--token` is present), and `DiscoveryRegistry`. Wire `scripts/discover-m3u.ts` on top of `parseM3u`, `probeChannels`, and `serializeM3u`, and bundle to `dist/discover-m3u.js` with dual runner `scripts/run-discover-m3u.cjs`.

**Tech Stack:** TypeScript (`strict: true`), Node.js built-ins (`fetch`, `node:fs/promises`, `node:path`), esbuild (`dist/discover-m3u.js`), Node built-in test runner (`npm test`).

**Spec:** `docs/superpowers/specs/2026-12-04-live-tv-github-discovery-design.md`

## Global Constraints

- Zero new npm dependencies.
- TypeScript `strict: true`: no `any`, no `@ts-ignore`, no empty `catch`.
- Explicit ESM relative imports; CJS+ESM dual `isMainModule` guard in `scripts/discover-m3u.ts` so `dist/discover-m3u.js` runs in Docker AND imports cleanly in ESM unit tests.
- Unit tests in `tests/live-tv/discovery.test.ts` (within 2 levels under `tests/`), mocked `fetch` (no live GitHub HTTP calls in `npm test`).
- Never mutate `.env*` or touch existing Movies/Series or `/en-vivo` UI code.

## Review Focus

1. **GitHub API rate limits (`403`/`429`) or missing `GITHUB_TOKEN`** — `GitHubCodeDiscovery` must stay inactive without a token; `GitHubRepoDiscovery` must report rate-limit failures cleanly in `warnings` rather than crashing the whole run if partial results exist; pinned in Task 1.
2. **Non-ASCII / space-containing file paths in GitHub repo trees** — `raw.githubusercontent.com` URLs must encode each path segment (`encodeURIComponent`) without encoding `/` slashes; pinned in Task 1.
3. **Oversized or HTML-error raw downloads (>5 MB or non-M3U)** — `discoverAndCleanM3u` must skip files exceeding `maxFileBytes` (default 5 MB) and ignore unreachable raw files cleanly; pinned in Task 2.
4. **Channel filtering (`--filter`) and safe probe caps (`--max-channels`)** — invalid regex in `--filter` must throw a clear user-facing error; `--max-channels` must bound probing after deduplication and filtering; pinned in Task 2.
5. **Production Docker execution without `tests/register.mjs` & nested `--output` paths** — `dist/discover-m3u.js` must run standalone via `scripts/run-discover-m3u.cjs` and create missing parent directories (`mkdir(..., { recursive: true })`) before atomic write; pinned in Task 3.

---

### Task 1: Discovery Contracts, GitHub Strategies (`Repo` + `Code`) & Registry

**Files:**
- Create: `lib/live-tv/discovery/types.ts`
- Create: `lib/live-tv/discovery/github-repo.discovery.ts`
- Create: `lib/live-tv/discovery/github-code.discovery.ts`
- Create: `lib/live-tv/discovery/registry.ts`
- Modify: `lib/live-tv/index.ts` (re-export discovery types and registry)
- Test: `tests/live-tv/discovery.test.ts`

**Interfaces:**
- Consumes: none outside Node built-ins.
- Produces:
  - `lib/live-tv/discovery/types.ts`: `DiscoveredPlaylist`, `DiscoveryQueryOptions`, `DiscoveryResult`, `PlaylistDiscoveryStrategy`
  - `lib/live-tv/discovery/github-repo.discovery.ts`: `GitHubRepoDiscovery`
  - `lib/live-tv/discovery/github-code.discovery.ts`: `GitHubCodeDiscovery`
  - `lib/live-tv/discovery/registry.ts`: `DiscoveryRegistry`, `createDefaultDiscoveryRegistry(options?)`

- [ ] **Step 1: Write failing tests for `GitHubRepoDiscovery`, `GitHubCodeDiscovery`, and `DiscoveryRegistry`**

In `tests/live-tv/discovery.test.ts`:
- Assert `GitHubRepoDiscovery` sends recency `pushed:>YYYY-MM-DD` + `sort=updated`, walks `/git/trees/<branch>?recursive=1`, picks `.m3u`/`.m3u8` files, encodes spaces/accents per path segment (preserving `/`), and respects `maxRepos`/`maxFiles`.
- Assert `GitHubCodeDiscovery` is inactive when `token` is absent, and when `token` is provided queries `/search/code` with `Authorization: Bearer <token>` and converts matched repo items into `raw.githubusercontent.com` URLs.
- Assert `DiscoveryRegistry` deduplicates `rawUrl` across strategies and captures strategy errors/rate limits into `warnings` without aborting healthy strategies.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/discovery.test.ts`
Expected: FAIL with module-not-found error.

- [ ] **Step 3: Implement `lib/live-tv/discovery/*` and export from `lib/live-tv/index.ts`**

- `types.ts`: `DiscoveredPlaylist { rawUrl, repo, path, sourceKind, pushedAt? }`, `DiscoveryQueryOptions { query?, days?, maxRepos?, maxFiles?, token?, nowMs? }`, `DiscoveryResult { playlists: DiscoveredPlaylist[]; warnings: string[] }`, `PlaylistDiscoveryStrategy { readonly kind: string; isEnabled(options: DiscoveryQueryOptions): boolean; discover(options: DiscoveryQueryOptions): Promise<DiscoveredPlaylist[]> }`.
- `github-repo.discovery.ts`: query `/search/repositories`, compute `pushed:>YYYY-MM-DD` from `days` (default `14`), fetch `/git/trees/<default_branch>?recursive=1` per repo, filter `.m3u`/`.m3u8` blobs (size <= 5 MB when provided), encode path segments cleanly for `https://raw.githubusercontent.com/<full_name>/<branch>/<encodedPath>`. Handle `403`/`429` with clear rate-limit error messages.
- `github-code.discovery.ts`: `isEnabled` returns `Boolean(options.token || process.env.GITHUB_TOKEN)`; queries `/search/code?q="#EXTM3U"+<query>+extension:m3u` and derives raw URLs using `repository.full_name`, `path`, and commit/HEAD ref.
- `registry.ts`: `DiscoveryRegistry` runs enabled strategies via `Promise.allSettled`, deduplicates by `rawUrl`, caps total files to `maxFiles`, and collects warnings.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/live-tv/discovery.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/live-tv/discovery/ lib/live-tv/index.ts tests/live-tv/discovery.test.ts
git commit -m "feat(live-tv): add GitHub IPTV discovery strategies and registry"
```

---

### Task 2: Discovery + Auto-Clean Pipeline CLI (`scripts/discover-m3u.ts`)

**Files:**
- Create: `scripts/discover-m3u.ts`
- Test: `tests/live-tv/discovery.test.ts` (append CLI arg parsing + local mock HTTP E2E test for `discoverAndCleanM3u`)

**Interfaces:**
- Consumes: `createDefaultDiscoveryRegistry`, `DiscoveryRegistry`, `parseM3u`, `probeChannels`, `serializeM3u`, `BROWSER_UA`.
- Produces:
  - `scripts/discover-m3u.ts`: `DiscoverCliOptions`, `DiscoverSummary`, `parseDiscoverArgs(argv: string[]): DiscoverCliOptions`, `discoverAndCleanM3u(options, deps?): Promise<DiscoverSummary>`, plus CJS+ESM dual `isMainModule` CLI entry.

- [ ] **Step 1: Add failing tests for `parseDiscoverArgs` and `discoverAndCleanM3u` E2E**

In `tests/live-tv/discovery.test.ts`:
- Assert `parseDiscoverArgs` parses `--query/-q`, `--days/-d`, `--filter/-f`, `--output/-o`, `--max-repos`, `--max-files`, `--max-channels`, `--concurrency/-c`, `--timeout/-t`, `--hls-only`, `--no-verify-segment`, `--skip-clean`, `--token`, and rejects invalid regex in `--filter`.
- Spin up a local `node:http` server serving two raw M3U playlists (1 alive HLS channel, 1 dead 404 channel, 1 oversized/non-matching channel, 1 duplicate URL across lists), inject a mock `DiscoveryRegistry`, run `discoverAndCleanM3u` into a nested temp output path (`nested/dir/out.m3u`), and assert parent dir created, duplicates removed, `--filter` applied, dead channel stripped, and valid `#EXTM3U` written.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/live-tv/discovery.test.ts`
Expected: FAIL with module-not-found for `@/scripts/discover-m3u`.

- [ ] **Step 3: Implement `scripts/discover-m3u.ts`**

- Download discovered playlists concurrently (respecting `MAX_PLAYLIST_BYTES = 5 * 1024 * 1024`), parse via `parseM3u`, merge and deduplicate by `entry.url`, apply optional case-insensitive regex `--filter` against `entry.name` + `entry.group`, slice to `--max-channels` (default `400`), run `probeChannels` unless `--skip-clean` is set, sort by `group` + `name`, `mkdir(dirname(outputPath), { recursive: true })`, write atomically (`tmp` -> `rename`), and print clear summary + warnings.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/live-tv/discovery.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/discover-m3u.ts tests/live-tv/discovery.test.ts
git commit -m "feat(live-tv): add discover-m3u CLI pipeline with filter and auto-clean"
```

---

### Task 3: Production Bundle (`dist/discover-m3u.js`), Dual Runner & Verification

**Files:**
- Create: `scripts/run-discover-m3u.cjs`
- Modify: `package.json:7-14` (bundle `scripts/discover-m3u.ts` in `build:scripts`, add `"live:discover": "node scripts/run-discover-m3u.cjs"`)

**Interfaces:**
- Consumes: `scripts/discover-m3u.ts`, `dist/discover-m3u.js`, `tests/register.mjs`.
- Produces: `npm run live:discover` working in both local dev and production Docker.

- [ ] **Step 1: Create `scripts/run-discover-m3u.cjs` and update `package.json`**

- Mirror `scripts/run-clean-m3u.cjs` to run `dist/discover-m3u.js` when present and fall back to `node --import ./tests/register.mjs scripts/discover-m3u.ts` in dev.
- Append `&& esbuild scripts/discover-m3u.ts --bundle --platform=node --format=cjs --packages=external --outfile=dist/discover-m3u.js` to `build:scripts` and add `"live:discover": "node scripts/run-discover-m3u.cjs"`.

- [ ] **Step 2: Verify build, bundled execution, full test suite, type-check, and lint**

Run:
- `npm run build:scripts`
- `node dist/discover-m3u.js --help` and `npm run live:discover -- --help`
- `npm test`
- `npx tsc --noEmit`
- `npx eslint lib/live-tv/discovery/ scripts/discover-m3u.ts tests/live-tv/discovery.test.ts`
Expected: All pass with 0 errors.

- [ ] **Step 3: Live smoke-test of `npm run live:discover` with small cap into `$env:TEMP`**

Run: `npm run live:discover -- --query "latino" --days 30 --max-repos 3 --max-files 4 --max-channels 30 --timeout 4000 --output "$env:TEMP\discovered.clean.m3u"`
Expected: Discovers real recent GitHub repos/files, cleans them cleanly, writes valid `#EXTM3U` (remove temp file afterwards).

- [ ] **Step 4: Commit**

```bash
git add scripts/run-discover-m3u.cjs package.json
git commit -m "feat(live-tv): bundle discover-m3u for production Docker and add live:discover script"
```
