import {
  buildGitHubHeaders,
  buildGitHubHttpError,
  buildGitHubRawUrl,
  resolveGitHubToken,
} from "@/lib/live-tv/discovery/github-helpers";
import {
  DEFAULT_DISCOVERY_DAYS,
  DEFAULT_GITHUB_TIMEOUT_MS,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_PLAYLIST_BYTES,
  DEFAULT_MAX_REPOS,
  type DiscoveredPlaylist,
  type DiscoveryQueryOptions,
  type GitHubDiscoveryOptions,
  type PlaylistDiscoveryStrategy,
} from "@/lib/live-tv/discovery/types";

const GITHUB_API_BASE = "https://api.github.com";
const PLAYLIST_EXTENSION_PATTERN = /\.m3u8?$/i;
const IGNORED_PATH_PATTERN = /(^|\/)(node_modules|\.git|test|tests|fixtures?)\//i;
const MS_PER_DAY = 86_400_000;

interface RepoSearchItem {
  fullName: string;
  defaultBranch: string;
  pushedAt?: string;
}

interface GitTreeEntry {
  path: string;
  type: string;
  size?: number;
}

function formatCutoffDate(nowMs: number, days: number): string {
  const safeDays = Math.max(1, Math.floor(days));
  const cutoff = new Date(nowMs - safeDays * MS_PER_DAY);
  return cutoff.toISOString().slice(0, 10);
}

function buildRepoSearchQueries(query: string | undefined, cutoffDate: string): string[] {
  const rawQuery = (query ?? "").trim();
  const lower = rawQuery.toLowerCase();

  if (!rawQuery) {
    return [`iptv pushed:>${cutoffDate}`];
  }

  const hasIptv = /\biptv\b/.test(lower);
  const hasM3u = /\bm3u8?\b/.test(lower);
  if (hasIptv || hasM3u) {
    return [`${rawQuery} pushed:>${cutoffDate}`];
  }

  return [
    `${rawQuery} iptv pushed:>${cutoffDate}`,
    `${rawQuery} m3u pushed:>${cutoffDate}`,
  ];
}

function extractQueryTokens(query: string | undefined): string[] {
  if (!query) return [];
  return query
    .toLowerCase()
    .split(/[^a-z0-9áéíóúüñ]+/i)
    .filter((token) => token.length >= 3 && token !== "iptv" && token !== "m3u" && token !== "m3u8");
}

function selectRepoPlaylistEntries(
  entries: GitTreeEntry[],
  maxFileBytes: number,
  queryTokens: string[],
): GitTreeEntry[] {
  const candidates = entries.filter(
    (entry) =>
      entry.type === "blob" &&
      PLAYLIST_EXTENSION_PATTERN.test(entry.path) &&
      !IGNORED_PATH_PATTERN.test(entry.path) &&
      (entry.size === undefined || entry.size <= maxFileBytes),
  );

  if (queryTokens.length === 0 || candidates.length <= 1) {
    return candidates;
  }

  const matching = candidates.filter((entry) => {
    const lowerPath = entry.path.toLowerCase();
    return queryTokens.some((token) => lowerPath.includes(token));
  });

  // In multi-playlist repos (e.g. per-country indexes), prefer only files matching the user's query
  return matching.length > 0 ? matching : candidates;
}

function parseRepoItems(payload: unknown): RepoSearchItem[] {
  if (typeof payload !== "object" || payload === null || !("items" in payload)) {
    return [];
  }
  const rawItems = (payload as { items?: unknown }).items;
  if (!Array.isArray(rawItems)) return [];

  const repos: RepoSearchItem[] = [];
  for (const item of rawItems) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.full_name !== "string" || record.full_name.length === 0) continue;
    const defaultBranch =
      typeof record.default_branch === "string" && record.default_branch.length > 0
        ? record.default_branch
        : "main";
    const pushedAt = typeof record.pushed_at === "string" ? record.pushed_at : undefined;
    repos.push({
      fullName: record.full_name,
      defaultBranch,
      pushedAt,
    });
  }
  return repos;
}

function parseTreeEntries(payload: unknown): GitTreeEntry[] {
  if (typeof payload !== "object" || payload === null || !("tree" in payload)) {
    return [];
  }
  const rawTree = (payload as { tree?: unknown }).tree;
  if (!Array.isArray(rawTree)) return [];

  const entries: GitTreeEntry[] = [];
  for (const item of rawTree) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.path !== "string" || typeof record.type !== "string") continue;
    entries.push({
      path: record.path,
      type: record.type,
      size: typeof record.size === "number" ? record.size : undefined,
    });
  }
  return entries;
}

export class GitHubRepoDiscovery implements PlaylistDiscoveryStrategy {
  readonly kind = "github-repo";

  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxFileBytes: number;

  constructor(options: GitHubDiscoveryOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_GITHUB_TIMEOUT_MS;
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_PLAYLIST_BYTES;
  }

  isEnabled(options: DiscoveryQueryOptions = {}): boolean {
    void options;
    return true;
  }

  async discover(options: DiscoveryQueryOptions = {}): Promise<DiscoveredPlaylist[]> {
    const days = options.days ?? DEFAULT_DISCOVERY_DAYS;
    const maxRepos = Math.max(1, options.maxRepos ?? DEFAULT_MAX_REPOS);
    const maxFiles = Math.max(1, options.maxFiles ?? DEFAULT_MAX_FILES);
    const nowMs = options.nowMs ?? Date.now();
    const token = resolveGitHubToken(options.token);
    const headers = buildGitHubHeaders(token);

    const cutoffDate = formatCutoffDate(nowMs, days);
    const searchQueries = buildRepoSearchQueries(options.query, cutoffDate);
    const queryTokens = extractQueryTokens(options.query);
    const repos: RepoSearchItem[] = [];
    const seenRepos = new Set<string>();

    for (let qIdx = 0; qIdx < searchQueries.length && repos.length < maxRepos; qIdx += 1) {
      const searchQuery = searchQueries[qIdx];
      const searchUrl = `${GITHUB_API_BASE}/search/repositories?q=${encodeURIComponent(searchQuery)}&sort=updated&order=desc&per_page=${Math.min(maxRepos, 100)}`;

      const searchResponse = await this.fetchFn(searchUrl, {
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!searchResponse.ok) {
        const err = await buildGitHubHttpError(searchResponse, "repository search");
        if (repos.length > 0) {
          options.onWarning?.(`${err.message} Continuing with ${repos.length} repo(s) found.`);
          break;
        }
        throw err;
      }

      for (const item of parseRepoItems(await searchResponse.json())) {
        if (repos.length >= maxRepos) break;
        if (seenRepos.has(item.fullName)) continue;
        seenRepos.add(item.fullName);
        repos.push(item);
      }
    }

    const discovered: DiscoveredPlaylist[] = [];

    for (const repo of repos) {
      if (discovered.length >= maxFiles) break;

      const encodedBranch = repo.defaultBranch
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/");
      const treeUrl = `${GITHUB_API_BASE}/repos/${repo.fullName}/git/trees/${encodedBranch}?recursive=1`;

      let treeResponse: Response;
      try {
        treeResponse = await this.fetchFn(treeUrl, {
          headers,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        options.onWarning?.(`Skipping repo ${repo.fullName}: ${message}`);
        continue;
      }

      if (!treeResponse.ok) {
        if (treeResponse.status === 403 || treeResponse.status === 429) {
          const err = await buildGitHubHttpError(treeResponse, `tree scan (${repo.fullName})`);
          if (/rate limit/i.test(err.message)) {
            if (discovered.length > 0) {
              options.onWarning?.(
                `${err.message} Returning ${discovered.length} playlist(s) found so far.`,
              );
              break;
            }
            throw err;
          }
          options.onWarning?.(`Skipping repo ${repo.fullName}: ${err.message}`);
          continue;
        }
        await treeResponse.body?.cancel().catch(() => undefined);
        options.onWarning?.(
          `Skipping repo ${repo.fullName}: tree request returned HTTP ${treeResponse.status}`,
        );
        continue;
      }

      let treePayload: unknown;
      try {
        treePayload = await treeResponse.json();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        options.onWarning?.(`Skipping repo ${repo.fullName}: invalid tree JSON (${message})`);
        continue;
      }

      const entries = selectRepoPlaylistEntries(
        parseTreeEntries(treePayload),
        this.maxFileBytes,
        queryTokens,
      );
      for (const entry of entries) {
        if (discovered.length >= maxFiles) break;

        discovered.push({
          rawUrl: buildGitHubRawUrl(repo.fullName, repo.defaultBranch, entry.path),
          repo: repo.fullName,
          path: entry.path,
          sourceKind: this.kind,
          pushedAt: repo.pushedAt,
        });
      }
    }

    return discovered;
  }
}
