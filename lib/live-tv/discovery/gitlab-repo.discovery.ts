import {
  DEFAULT_DISCOVERY_DAYS,
  DEFAULT_GITHUB_TIMEOUT_MS,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_REPOS,
  type DiscoveredPlaylist,
  type DiscoveryQueryOptions,
  type PlaylistDiscoveryStrategy,
} from "@/lib/live-tv/discovery/types";
import { BROWSER_UA } from "@/utils/browser";

const GITLAB_API_BASE = "https://gitlab.com/api/v4";
const PLAYLIST_EXT_PATTERN = /\.(m3u8?)$/i;

export interface GitLabDiscoveryOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

interface GitLabProjectItem {
  id: number;
  path_with_namespace: string;
  default_branch?: string | null;
  last_activity_at?: string;
}

interface GitLabTreeEntry {
  type: string;
  path: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function encodeFilePath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function parseProjectItems(raw: unknown): GitLabProjectItem[] {
  if (!Array.isArray(raw)) return [];
  const items: GitLabProjectItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (
      typeof entry.id === "number" &&
      typeof entry.path_with_namespace === "string" &&
      entry.path_with_namespace.length > 0
    ) {
      items.push({
        id: entry.id,
        path_with_namespace: entry.path_with_namespace,
        default_branch:
          typeof entry.default_branch === "string" ? entry.default_branch : null,
        last_activity_at:
          typeof entry.last_activity_at === "string"
            ? entry.last_activity_at
            : undefined,
      });
    }
  }
  return items;
}

function parseTreeEntries(raw: unknown): GitLabTreeEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: GitLabTreeEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.type === "string" && typeof item.path === "string") {
      entries.push({ type: item.type, path: item.path });
    }
  }
  return entries;
}

export class GitLabRepoDiscovery implements PlaylistDiscoveryStrategy {
  public readonly kind = "gitlab-repo";
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: GitLabDiscoveryOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_GITHUB_TIMEOUT_MS;
  }

  public isEnabled(): boolean {
    return true;
  }

  public async discover(
    options: DiscoveryQueryOptions,
  ): Promise<DiscoveredPlaylist[]> {
    const query = (options.query ?? "iptv latino").trim();
    const days = options.days ?? DEFAULT_DISCOVERY_DAYS;
    const maxRepos = options.maxRepos ?? DEFAULT_MAX_REPOS;
    const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    const nowMs = options.nowMs ?? Date.now();
    const cutoffMs = nowMs - days * 24 * 60 * 60 * 1000;

    const searchUrl = new URL(`${GITLAB_API_BASE}/projects`);
    searchUrl.searchParams.set("search", query);
    searchUrl.searchParams.set("order_by", "last_activity_at");
    searchUrl.searchParams.set("sort", "desc");
    searchUrl.searchParams.set("per_page", String(Math.min(maxRepos * 2, 30)));

    let projects: GitLabProjectItem[];
    try {
      const response = await this.fetchFn(searchUrl.toString(), {
        headers: {
          accept: "application/json",
          "user-agent": BROWSER_UA,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        options.onWarning?.(
          `[gitlab-repo] Project search failed for "${query}": HTTP ${response.status}`,
        );
        return [];
      }

      projects = parseProjectItems(await response.json());
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      options.onWarning?.(
        `[gitlab-repo] Project search failed for "${query}": ${message}`,
      );
      return [];
    }

    const discovered: DiscoveredPlaylist[] = [];
    const seenUrls = new Set<string>();
    let inspectedRepos = 0;

    for (const project of projects) {
      if (inspectedRepos >= maxRepos || discovered.length >= maxFiles) {
        break;
      }

      if (project.last_activity_at) {
        const activityMs = Date.parse(project.last_activity_at);
        if (Number.isFinite(activityMs) && activityMs < cutoffMs) {
          continue;
        }
      }

      const branch = project.default_branch?.trim() || "main";
      inspectedRepos += 1;

      const treeUrl = new URL(
        `${GITLAB_API_BASE}/projects/${project.id}/repository/tree`,
      );
      treeUrl.searchParams.set("recursive", "true");
      treeUrl.searchParams.set("per_page", "100");
      treeUrl.searchParams.set("ref", branch);

      try {
        const treeRes = await this.fetchFn(treeUrl.toString(), {
          headers: {
            accept: "application/json",
            "user-agent": BROWSER_UA,
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (!treeRes.ok) {
          options.onWarning?.(
            `[gitlab-repo] Skipping project ${project.path_with_namespace}: HTTP ${treeRes.status}`,
          );
          continue;
        }

        const treeEntries = parseTreeEntries(await treeRes.json());
        for (const entry of treeEntries) {
          if (discovered.length >= maxFiles) break;
          if (entry.type !== "blob") continue;
          if (!PLAYLIST_EXT_PATTERN.test(entry.path)) continue;

          const rawUrl = `https://gitlab.com/${project.path_with_namespace}/-/raw/${encodeURIComponent(branch)}/${encodeFilePath(entry.path)}`;
          if (seenUrls.has(rawUrl)) continue;
          seenUrls.add(rawUrl);

          discovered.push({
            rawUrl,
            repo: `gitlab:${project.path_with_namespace}`,
            path: entry.path,
            sourceKind: this.kind,
            pushedAt: project.last_activity_at,
          });
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        options.onWarning?.(
          `[gitlab-repo] Skipping project ${project.path_with_namespace}: ${message}`,
        );
      }
    }

    return discovered;
  }
}
