# GitHub IPTV Discovery & Auto-Clean CLI (`npm run live:discover`) — Short Design

**Date:** 2026-12-04  
**Workspace:** `C:\Users\Usuario\Desktop\Work\liss-tv`  
**Size:** Small change (CLI extension over existing `lib/live-tv/` core)  
**Status:** Approved

---

## Intent & Why

Public IPTV stream links expire quickly. Instead of manually hunting GitHub for fresh `#EXTM3U` playlists and running `npm run live:clean` on each one, `npm run live:discover` finds **recently updated** public IPTV `.m3u` / `.m3u8` lists on GitHub, merges and deduplicates their channels, and automatically verifies/cleans them using the existing `lib/live-tv/` prober and serializer—producing a fresh, ready-to-use `.m3u` playlist in one command (locally and inside production Docker).

## Goals, Non-Goals & Anti-Goals

- **Goals:**
  - OCP-compliant `PlaylistDiscoveryStrategy` interface under `lib/live-tv/discovery/`.
  - `GitHubRepoDiscovery` (always active, works with or without `GITHUB_TOKEN`): searches `/search/repositories?q=<query>+iptv+m3u+pushed:>YYYY-MM-DD&sort=updated&order=desc`, inspects each repo's file tree (`/git/trees/<default_branch>?recursive=1`) for `.m3u`/`.m3u8` files (skipping huge/unrelated paths), and constructs `raw.githubusercontent.com` URLs.
  - `GitHubCodeDiscovery` (auto-enabled when `GITHUB_TOKEN` is configured via env or `--token`): searches `/search/code?q="#EXTM3U"+<query>+extension:m3u` to discover standalone `#EXTM3U` files or specific channels.
  - Reuse existing `parseM3u`, `probeChannels`, and `serializeM3u` (zero duplication) with optional `--filter <keywords>`, `--days <n>`, `--max-repos <n>`, `--max-files <n>`, `--max-channels <n>`, `--concurrency <n>`, `--timeout <ms>`, `--hls-only`, `--no-verify-segment`, `--skip-clean`, and `--output <path>` (creating parent directories automatically and writing atomically).
  - Production Docker support: bundle `scripts/discover-m3u.ts` -> `dist/discover-m3u.js` in `npm run build:scripts` + dual runner `scripts/run-discover-m3u.cjs` (`npm run live:discover`).
- **Non-Goals:**
  - No UI or HTTP endpoints for discovery; CLI-only workflow.
  - No Playwright/HTML scraping of `github.com/search` (official GitHub REST API only; respects rate limits cleanly with clear messages).
  - No automatic mutation of `.env` or auto-restarting the Next.js server.
- **Anti-Goals:**
  - Probing unbounded tens of thousands of channels on a single run (capped safely via `--max-channels`, default `400`, `--max-repos` default `8`, `--max-files` default `20`).
  - Leaving unhandled rate-limit (`403`/`429`) crashes or duplicate channels across discovered playlists.

## Constraints

- Zero new npm dependencies (Node built-in `fetch`, `node:fs/promises`, `node:path`).
- TypeScript `strict: true`, no `any`, no `@ts-ignore`, no empty `catch`.
- Works in both local dev (TS hook) and production Docker (`dist/discover-m3u.js`, CJS-compatible `isMainModule`).
- All unit tests mocked (no live GitHub HTTP calls in `npm test`), placed in `tests/live-tv/discovery.test.ts`.

## Approaches Considered

1. **Hybrid Strategy Discovery (`GitHubRepoDiscovery` + optional `GitHubCodeDiscovery`) + Integrated Clean Pipeline *(Selected)*:** Works immediately with zero token via recency-sorted `/search/repositories`, gains deep `#EXTM3U`/channel search automatically when `GITHUB_TOKEN` is set, follows OCP, and outputs a clean `.m3u` in one command.
2. **GitHub Code Search Only (`/search/code`):** Hard-requires `GITHUB_TOKEN` (`401` without it) and lacks recency sorting (`sort=indexed` deprecated), causing high dead-link rates from stale repos.
3. **URL-List-Only Discovery + Manual `live:clean`:** Requires manual second step per URL; already subsumed by `--skip-clean` in Approach 1.

## Architecture & CLI Interface

```text
lib/live-tv/discovery/
├── types.ts                  # DiscoveredPlaylist, DiscoveryOptions, PlaylistDiscoveryStrategy
├── github-repo.discovery.ts  # Recent IPTV repos -> git tree -> raw.githubusercontent.com .m3u/.m3u8 URLs
├── github-code.discovery.ts  # Optional /search/code #EXTM3U strategy (active when GITHUB_TOKEN is provided)
└── registry.ts               # DiscoveryRegistry (runs active strategies, deduplicates raw URLs, handles partial errors/rate limits)

scripts/
├── discover-m3u.ts           # CLI entry + exported parseDiscoverArgs / discoverAndCleanM3u (CJS+ESM safe)
└── run-discover-m3u.cjs      # Dual prod/dev runner (dist/discover-m3u.js -> TS fallback)
```

Example usage:
```bash
# Find recent general/Spanish IPTV lists from last 7 days and clean automatically:
npm run live:discover -- --query "latino" --days 7 --output data/discovered.clean.m3u

# Filter specific channels/groups before probing, or skip cleaning to inspect raw merged list:
npm run live:discover -- --query "deportes" --filter "espn|fox|deportes" --max-channels 300 --output data/deportes.clean.m3u
```

## Decisions Left to the Builder

- Exact per-file byte limit when downloading raw `.m3u` files (e.g., skip files > 5 MB so giant 50MB dump repos don't stall discovery).
- Exact summary log formatting and progress output cadence.
