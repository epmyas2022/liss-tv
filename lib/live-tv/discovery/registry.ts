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
            const formatted = `[${strategy.kind}] ${warning}`;
            warnings.push(formatted);
            options.onWarning?.(formatted);
          },
        }),
      ),
    );

    const strategyBuckets: DiscoveredPlaylist[][] = [];

    for (let i = 0; i < settled.length; i += 1) {
      const outcome = settled[i];
      const strategy = enabledStrategies[i];

      if (outcome.status === "rejected") {
        const message =
          outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        const formatted = `[${strategy.kind}] ${message}`;
        warnings.push(formatted);
        options.onWarning?.(formatted);
        continue;
      }

      if (outcome.value.length > 0) {
        strategyBuckets.push(outcome.value);
      }
    }

    const playlists: DiscoveredPlaylist[] = [];
    const seenUrls = new Set<string>();
    const cursors = new Array<number>(strategyBuckets.length).fill(0);

    let madeProgress = true;
    while (playlists.length < maxFiles && madeProgress) {
      madeProgress = false;
      for (let b = 0; b < strategyBuckets.length && playlists.length < maxFiles; b += 1) {
        const bucket = strategyBuckets[b];
        while (cursors[b] < bucket.length) {
          const candidate = bucket[cursors[b]];
          cursors[b] += 1;
          if (seenUrls.has(candidate.rawUrl)) continue;
          seenUrls.add(candidate.rawUrl);
          playlists.push(candidate);
          madeProgress = true;
          break;
        }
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
