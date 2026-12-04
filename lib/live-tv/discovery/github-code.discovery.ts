import {
  buildGitHubHeaders,
  buildGitHubHttpError,
  buildGitHubRawUrl,
  resolveGitHubToken,
} from "@/lib/live-tv/discovery/github-helpers";
import {
  DEFAULT_GITHUB_TIMEOUT_MS,
  DEFAULT_MAX_FILES,
  type DiscoveredPlaylist,
  type DiscoveryQueryOptions,
  type GitHubDiscoveryOptions,
  type PlaylistDiscoveryStrategy,
} from "@/lib/live-tv/discovery/types";

const GITHUB_API_BASE = "https://api.github.com";
const PLAYLIST_EXTENSION_PATTERN = /\.m3u8?$/i;

interface CodeSearchItem {
  repoFullName: string;
  path: string;
  ref: string;
}

function extractRefFromHtmlUrl(htmlUrl: string | undefined, fallbackBranch: string): string {
  if (!htmlUrl) return fallbackBranch;
  const match = htmlUrl.match(/\/blob\/([^/]+)\//);
  return match?.[1] ? decodeURIComponent(match[1]) : fallbackBranch;
}

function buildCodeSearchQuery(query?: string): string {
  const raw = (query ?? "").trim();
  const terms: string[] = ['"#EXTM3U"'];
  if (raw) terms.push(raw);
  if (!/\bextension:\s*m3u8?\b/i.test(raw)) {
    terms.push("extension:m3u");
  }
  return terms.join(" ");
}

function parseCodeItems(payload: unknown): CodeSearchItem[] {
  if (typeof payload !== "object" || payload === null || !("items" in payload)) {
    return [];
  }
  const rawItems = (payload as { items?: unknown }).items;
  if (!Array.isArray(rawItems)) return [];

  const parsed: CodeSearchItem[] = [];
  for (const item of rawItems) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const path = typeof record.path === "string" ? record.path : "";
    if (!path || !PLAYLIST_EXTENSION_PATTERN.test(path)) continue;

    const repoObj =
      typeof record.repository === "object" && record.repository !== null
        ? (record.repository as Record<string, unknown>)
        : null;
    const repoFullName =
      repoObj && typeof repoObj.full_name === "string" ? repoObj.full_name : "";
    if (!repoFullName) continue;

    const defaultBranch =
      repoObj && typeof repoObj.default_branch === "string" && repoObj.default_branch.length > 0
        ? repoObj.default_branch
        : "HEAD";
    const htmlUrl = typeof record.html_url === "string" ? record.html_url : undefined;
    const ref = extractRefFromHtmlUrl(htmlUrl, defaultBranch);

    parsed.push({ repoFullName, path, ref });
  }
  return parsed;
}

export class GitHubCodeDiscovery implements PlaylistDiscoveryStrategy {
  readonly kind = "github-code";

  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: GitHubDiscoveryOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_GITHUB_TIMEOUT_MS;
  }

  isEnabled(options: DiscoveryQueryOptions = {}): boolean {
    return Boolean(resolveGitHubToken(options.token));
  }

  async discover(options: DiscoveryQueryOptions = {}): Promise<DiscoveredPlaylist[]> {
    const token = resolveGitHubToken(options.token);
    if (!token) return [];

    const maxFiles = Math.max(1, options.maxFiles ?? DEFAULT_MAX_FILES);
    const searchQuery = buildCodeSearchQuery(options.query);
    const url = `${GITHUB_API_BASE}/search/code?q=${encodeURIComponent(searchQuery)}&per_page=${Math.min(maxFiles, 100)}`;

    const response = await this.fetchFn(url, {
      headers: buildGitHubHeaders(token),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw await buildGitHubHttpError(response, "code search");
    }

    const items = parseCodeItems(await response.json()).slice(0, maxFiles);
    return items.map((item) => ({
      rawUrl: buildGitHubRawUrl(item.repoFullName, item.ref, item.path),
      repo: item.repoFullName,
      path: item.path,
      sourceKind: this.kind,
    }));
  }
}
