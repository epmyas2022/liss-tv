export interface DiscoveredPlaylist {
  rawUrl: string;
  repo: string;
  path: string;
  sourceKind: string;
  pushedAt?: string;
}

export interface DiscoveryQueryOptions {
  query?: string;
  days?: number;
  maxRepos?: number;
  maxFiles?: number;
  token?: string;
  nowMs?: number;
  onWarning?: (warning: string) => void;
}

export interface DiscoveryResult {
  playlists: DiscoveredPlaylist[];
  warnings: string[];
}

export interface PlaylistDiscoveryStrategy {
  readonly kind: string;
  isEnabled(options: DiscoveryQueryOptions): boolean;
  discover(options: DiscoveryQueryOptions): Promise<DiscoveredPlaylist[]>;
}

export interface GitHubDiscoveryOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxFileBytes?: number;
}

export const DEFAULT_DISCOVERY_DAYS = 14;
export const DEFAULT_MAX_REPOS = 8;
export const DEFAULT_MAX_FILES = 20;
export const DEFAULT_MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;
export const DEFAULT_GITHUB_TIMEOUT_MS = 12_000;
