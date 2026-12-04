import { GitHubCodeDiscovery } from "@/lib/live-tv/discovery/github-code.discovery";
import { GitHubRepoDiscovery } from "@/lib/live-tv/discovery/github-repo.discovery";
import {
  DEFAULT_MAX_FILES,
  type DiscoveredPlaylist,
  type DiscoveryQueryOptions,
  type DiscoveryResult,
  type GitHubDiscoveryOptions,
  type PlaylistDiscoveryStrategy,
} from "@/lib/live-tv/discovery/types";

export class DiscoveryRegistry {
  private readonly strategies: PlaylistDiscoveryStrategy[];

  constructor(strategies: PlaylistDiscoveryStrategy[]) {
    this.strategies = strategies;
  }

  async discover(options: DiscoveryQueryOptions = {}): Promise<DiscoveryResult> {
    const warnings: string[] = [];
    const maxFiles = Math.max(1, options.maxFiles ?? DEFAULT_MAX_FILES);
    const enabledStrategies = this.strategies.filter((strategy) => strategy.isEnabled(options));

    const settled = await Promise.allSettled(
      enabledStrategies.map((strategy) =>
        strategy.discover({
          ...options,
          onWarning: (warning) => {
            warnings.push(`[${strategy.kind}] ${warning}`);
          },
        }),
      ),
    );

    const playlists: DiscoveredPlaylist[] = [];
    const seenUrls = new Set<string>();

    for (let i = 0; i < settled.length; i += 1) {
      const outcome = settled[i];
      const strategy = enabledStrategies[i];

      if (outcome.status === "rejected") {
        const message =
          outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        warnings.push(`[${strategy.kind}] ${message}`);
        continue;
      }

      for (const playlist of outcome.value) {
        if (playlists.length >= maxFiles) break;
        if (seenUrls.has(playlist.rawUrl)) continue;
        seenUrls.add(playlist.rawUrl);
        playlists.push(playlist);
      }
    }

    return { playlists, warnings };
  }
}

export function createDefaultDiscoveryRegistry(
  options: GitHubDiscoveryOptions = {},
): DiscoveryRegistry {
  return new DiscoveryRegistry([
    new GitHubRepoDiscovery(options),
    new GitHubCodeDiscovery(options),
  ]);
}
