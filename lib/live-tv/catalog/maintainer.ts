import { access, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { matchCatalogChannel } from "@/lib/live-tv/catalog/matcher";
import {
  classifyQualityTier,
  inferNameResolutionHeight,
  isHdTier,
  qualityTierRank,
  resolveEffectiveHeight,
} from "@/lib/live-tv/catalog/quality";
import {
  buildCanonicalOutputEntry,
  DEFAULT_MAX_SOURCES_PER_CHANNEL,
  resolveMaxSourcesForChannel,
  selectTopCandidates,
  type ProbedCatalogCandidate,
} from "@/lib/live-tv/catalog/ranker";
import {
  loadLiveCatalogConfig,
  type LiveCatalogConfig,
} from "@/lib/live-tv/catalog/schema";
import { CuratedUrlDiscovery } from "@/lib/live-tv/discovery/curated-url.discovery";
import { GitHubCodeDiscovery } from "@/lib/live-tv/discovery/github-code.discovery";
import { GitHubRepoDiscovery } from "@/lib/live-tv/discovery/github-repo.discovery";
import { GitLabRepoDiscovery } from "@/lib/live-tv/discovery/gitlab-repo.discovery";
import { DiscoveryRegistry } from "@/lib/live-tv/discovery/registry";
import {
  DEFAULT_MAX_PLAYLIST_BYTES,
  type DiscoveredPlaylist,
} from "@/lib/live-tv/discovery/types";
import { parseM3u } from "@/lib/live-tv/parser";
import { probeChannel } from "@/lib/live-tv/prober";
import { isRadioEntry } from "@/lib/live-tv/radio-filter";
import { serializeM3u } from "@/lib/live-tv/serializer";
import type { RawM3uEntry } from "@/lib/live-tv/types";
import { BROWSER_UA } from "@/utils/browser";

const DEFAULT_DOWNLOAD_CONCURRENCY = 6;
const M3U_MARKER_PATTERN = /#EXTM3U|#EXTINF/i;
const MIN_CHANNELS_FOR_RATIO_GUARD = 10;

export interface MaintainOptions {
  catalogPath?: string;
  output: string;
  reportPath?: string;
  seedDir?: string;
  cleanOnly: boolean;
  force: boolean;
  minSurvivalRatio: number;
  concurrency: number;
  timeoutMs: number;
  maxLatencyMs?: number;
  minThroughputKbps?: number;
  maxCandidatesPerChannel: number;
  maxSourcesPerChannel?: number;
  verifySegment: boolean;
  token?: string;
  cwd?: string;
}

export interface MaintainSummary {
  timestamp: string;
  catalogPath: string;
  output: string;
  reportPath?: string;
  playlistsDiscovered: number;
  playlistsLoaded: number;
  rawCandidates: number;
  matchedCandidates: number;
  probedCandidates: number;
  catalogTotal: number;
  foundTotal: number;
  totalSources: number;
  foundHd: number;
  foundSd: number;
  foundUnknownQuality: number;
  keptFromPrevious: number;
  replacedDead: number;
  upgradedToHd: number;
  missingCount: number;
  missingChannels: Array<{ id: string; name: string; group: string }>;
  durationMs: number;
  warnings: string[];
}

export interface MaintainDependencies {
  fetchFn?: typeof fetch;
  maxPlaylistBytes?: number;
  onProgress?: (completed: number, total: number, foundChannels: number) => void;
}

interface MatchedCandidate {
  entry: RawM3uEntry;
  channelId: string;
  affinityScore: number;
  fromPreviousOutput: boolean;
  fromSeed: boolean;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readResponseTextWithinLimit(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      throw new Error(`Playlist exceeds ${maxBytes} bytes (${declaredBytes} bytes)`);
    }
  }

  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) {
      throw new Error(`Playlist exceeds ${maxBytes} bytes (${buffer.byteLength} bytes)`);
    }
    return buffer.toString("utf8");
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error(`Playlist exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

async function loadSeedEntries(
  outputPath: string,
  seedDir: string | undefined,
  cwd: string,
  warnings: string[],
): Promise<{ previousEntries: RawM3uEntry[]; extraSeedEntries: RawM3uEntry[] }> {
  const previousEntries: RawM3uEntry[] = [];
  const extraSeedEntries: RawM3uEntry[] = [];

  const hasPreviousOutput = await fileExists(outputPath);
  if (hasPreviousOutput) {
    try {
      const text = await readFile(outputPath, "utf8");
      previousEntries.push(...parseM3u(text));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`Could not read previous output ${outputPath}: ${message}`);
    }
  }

  const effectiveSeedDir =
    seedDir !== undefined
      ? resolve(cwd, seedDir)
      : !hasPreviousOutput
        ? resolve(cwd, "data")
        : undefined;

  if (effectiveSeedDir && (await fileExists(effectiveSeedDir))) {
    try {
      const items = await readdir(effectiveSeedDir, { withFileTypes: true });
      for (const item of items) {
        if (!item.isFile()) continue;
        const ext = extname(item.name).toLowerCase();
        if (ext !== ".m3u" && ext !== ".m3u8") continue;
        const fullPath = join(effectiveSeedDir, item.name);
        if (resolve(fullPath) === resolve(outputPath)) continue;
        try {
          const text = await readFile(fullPath, "utf8");
          extraSeedEntries.push(...parseM3u(text));
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          warnings.push(`Skipped seed file ${fullPath}: ${message}`);
        }
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`Could not scan seed dir ${effectiveSeedDir}: ${message}`);
    }
  }

  return { previousEntries, extraSeedEntries };
}

async function discoverAllPlaylists(
  catalog: LiveCatalogConfig,
  options: MaintainOptions,
  fetchFn: typeof fetch,
  maxPlaylistBytes: number,
  warnings: string[],
): Promise<DiscoveredPlaylist[]> {
  const discovered: DiscoveredPlaylist[] = [];
  const seenUrls = new Set<string>();

  const addPlaylists = (items: DiscoveredPlaylist[]): void => {
    for (const item of items) {
      if (seenUrls.has(item.rawUrl)) continue;
      seenUrls.add(item.rawUrl);
      discovered.push(item);
    }
  };

  if (catalog.sources.curatedUrls.length > 0) {
    const curatedRegistry = new DiscoveryRegistry([
      new CuratedUrlDiscovery(catalog.sources.curatedUrls),
    ]);
    const curatedResult = await curatedRegistry.discover({
      maxFiles: catalog.sources.curatedUrls.length,
    });
    warnings.push(...curatedResult.warnings);
    addPlaylists(curatedResult.playlists);
  }

  if (catalog.sources.githubQueries.length > 0) {
    const githubRegistry = new DiscoveryRegistry([
      new GitHubRepoDiscovery({ fetchFn, maxFileBytes: maxPlaylistBytes }),
      new GitHubCodeDiscovery({ fetchFn, maxFileBytes: maxPlaylistBytes }),
    ]);

    for (const q of catalog.sources.githubQueries) {
      const result = await githubRegistry.discover({
        query: q.query,
        days: q.days,
        maxRepos: q.maxRepos,
        maxFiles: q.maxFiles,
        token: options.token,
      });
      warnings.push(...result.warnings);
      addPlaylists(result.playlists);
    }
  }

  if (catalog.sources.gitlabQueries && catalog.sources.gitlabQueries.length > 0) {
    const gitlabRegistry = new DiscoveryRegistry([
      new GitLabRepoDiscovery({ fetchFn }),
    ]);

    for (const q of catalog.sources.gitlabQueries) {
      const result = await gitlabRegistry.discover({
        query: q.query,
        days: q.days,
        maxRepos: q.maxRepos,
        maxFiles: q.maxFiles,
      });
      warnings.push(...result.warnings);
      addPlaylists(result.playlists);
    }
  }

  return discovered;
}

async function downloadPlaylists(
  playlists: DiscoveredPlaylist[],
  fetchFn: typeof fetch,
  timeoutMs: number,
  maxBytes: number,
  warnings: string[],
): Promise<{ loadedCount: number; entries: RawM3uEntry[] }> {
  const workerCount = Math.min(DEFAULT_DOWNLOAD_CONCURRENCY, Math.max(1, playlists.length));
  const perFileEntries: Array<RawM3uEntry[] | null> = new Array(playlists.length).fill(null);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < playlists.length) {
      const idx = nextIndex;
      nextIndex += 1;
      const playlist = playlists[idx];
      const sourceKey = `${playlist.repo}/${playlist.path}`;

      try {
        const response = await fetchFn(playlist.rawUrl, {
          headers: { "user-agent": BROWSER_UA },
          signal: AbortSignal.timeout(Math.max(timeoutMs, 10_000)),
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          warnings.push(`Skipped ${sourceKey}: HTTP ${response.status}`);
          continue;
        }
        const text = await readResponseTextWithinLimit(response, maxBytes);
        if (!M3U_MARKER_PATTERN.test(text)) {
          warnings.push(`Skipped ${sourceKey}: not a valid M3U playlist`);
          continue;
        }
        perFileEntries[idx] = parseM3u(text);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`Skipped ${sourceKey}: ${message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  let loadedCount = 0;
  const entries: RawM3uEntry[] = [];
  for (const list of perFileEntries) {
    if (!list) continue;
    loadedCount += 1;
    entries.push(...list);
  }

  return { loadedCount, entries };
}

function extractHostnameKey(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url;
  }
}

function countUniqueChannels(entries: RawM3uEntry[]): number {
  const keys = new Set<string>();
  for (const entry of entries) {
    const idKey = entry.tvgId?.trim().toLowerCase();
    const key = idKey
      ? `id:${idKey}`
      : `name:${entry.name.trim().toLowerCase()}::${entry.group.trim().toLowerCase()}`;
    keys.add(key);
  }
  return keys.size;
}

function preliminaryCandidateScore(candidate: MatchedCandidate): number {
  const nameHeight = inferNameResolutionHeight(candidate.entry);
  const tierRank = qualityTierRank(classifyQualityTier(nameHeight));
  const seedBonus = candidate.fromPreviousOutput ? 10 : candidate.fromSeed ? 5 : 0;
  return candidate.affinityScore * 100 + tierRank * 20 + seedBonus;
}

async function writeFileAtomically(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  try {
    await writeFile(tempPath, content, "utf8");
    await rename(tempPath, filePath);
  } catch (error: unknown) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function maintainLiveCatalog(
  options: MaintainOptions,
  deps: MaintainDependencies = {},
): Promise<MaintainSummary> {
  const startedAt = Date.now();
  const cwd = options.cwd ?? process.cwd();
  const fetchFn = deps.fetchFn ?? fetch;
  const maxPlaylistBytes = deps.maxPlaylistBytes ?? DEFAULT_MAX_PLAYLIST_BYTES;
  const warnings: string[] = [];

  const { config: catalog, sourcePath: catalogPath } = await loadLiveCatalogConfig({
    catalogPath: options.catalogPath,
    cwd,
  });

  const outputPath = resolve(cwd, options.output);
  const reportPath = options.reportPath ? resolve(cwd, options.reportPath) : undefined;

  const { previousEntries, extraSeedEntries } = await loadSeedEntries(
    outputPath,
    options.seedDir,
    cwd,
    warnings,
  );

  let playlistsDiscovered = 0;
  let playlistsLoaded = 0;
  let discoveredEntries: RawM3uEntry[] = [];

  if (!options.cleanOnly) {
    const discoveredPlaylists = await discoverAllPlaylists(
      catalog,
      options,
      fetchFn,
      maxPlaylistBytes,
      warnings,
    );
    playlistsDiscovered = discoveredPlaylists.length;

    const downloaded = await downloadPlaylists(
      discoveredPlaylists,
      fetchFn,
      options.timeoutMs,
      maxPlaylistBytes,
      warnings,
    );
    playlistsLoaded = downloaded.loadedCount;
    discoveredEntries = downloaded.entries;
  }

  const rawCandidates =
    previousEntries.length + extraSeedEntries.length + discoveredEntries.length;

  const candidatesByChannel = new Map<string, MatchedCandidate[]>();
  const seenChannelUrl = new Set<string>();
  const previousUrlByChannel = new Map<string, string>();

  const registerEntries = (
    entries: RawM3uEntry[],
    flags: { fromPreviousOutput: boolean; fromSeed: boolean },
  ): void => {
    for (const entry of entries) {
      if (isRadioEntry(entry)) continue;
      const match = matchCatalogChannel(entry, catalog);
      if (!match) continue;

      const key = `${match.channel.id}::${entry.url}`;
      if (seenChannelUrl.has(key)) continue;
      seenChannelUrl.add(key);

      if (flags.fromPreviousOutput && !previousUrlByChannel.has(match.channel.id)) {
        previousUrlByChannel.set(match.channel.id, entry.url);
      }

      let bucket = candidatesByChannel.get(match.channel.id);
      if (!bucket) {
        bucket = [];
        candidatesByChannel.set(match.channel.id, bucket);
      }
      bucket.push({
        entry,
        channelId: match.channel.id,
        affinityScore: match.affinityScore,
        fromPreviousOutput: flags.fromPreviousOutput,
        fromSeed: flags.fromSeed,
      });
    }
  };

  registerEntries(previousEntries, { fromPreviousOutput: true, fromSeed: true });
  registerEntries(extraSeedEntries, { fromPreviousOutput: false, fromSeed: true });
  registerEntries(discoveredEntries, { fromPreviousOutput: false, fromSeed: false });

  const cappedBuckets: MatchedCandidate[][] = [];
  const cap = Math.max(1, options.maxCandidatesPerChannel);
  for (const channel of catalog.channels) {
    const bucket = candidatesByChannel.get(channel.id);
    if (!bucket || bucket.length === 0) continue;
    bucket.sort((a, b) => {
      if (a.fromPreviousOutput !== b.fromPreviousOutput) {
        return a.fromPreviousOutput ? -1 : 1;
      }
      return preliminaryCandidateScore(b) - preliminaryCandidateScore(a);
    });
    cappedBuckets.push(bucket.slice(0, cap));
  }

  // Round-robin interleave across channels so early-stop skips redundant candidates effectively
  const probeQueue: MatchedCandidate[] = [];
  for (let round = 0; round < cap; round += 1) {
    let addedInRound = false;
    for (const bucket of cappedBuckets) {
      if (round < bucket.length) {
        probeQueue.push(bucket[round]);
        addedInRound = true;
      }
    }
    if (!addedInRound) break;
  }

  const matchedCandidates = probeQueue.length;
  const maxSourcesByChannel = new Map<string, number>();
  for (const channel of catalog.channels) {
    maxSourcesByChannel.set(
      channel.id,
      resolveMaxSourcesForChannel(channel.group, options.maxSourcesPerChannel),
    );
  }
  const probedByChannel = new Map<string, ProbedCatalogCandidate[]>();
  const fastHdHostsByChannel = new Map<string, Set<string>>();
  const earlyStoppedChannels = new Set<string>();
  const foundChannelIds = new Set<string>();

  const workerCount = Math.min(
    Math.max(1, options.concurrency),
    Math.max(1, probeQueue.length),
  );
  let cursor = 0;
  let completedProbes = 0;
  let probedCandidates = 0;

  const worker = async (): Promise<void> => {
    while (cursor < probeQueue.length) {
      const item = probeQueue[cursor];
      cursor += 1;

      if (earlyStoppedChannels.has(item.channelId)) {
        completedProbes += 1;
        deps.onProgress?.(completedProbes, probeQueue.length, foundChannelIds.size);
        continue;
      }

      probedCandidates += 1;
      const probe = await probeChannel(item.entry, {
        fetchFn: deps.fetchFn,
        timeoutMs: options.timeoutMs,
        maxLatencyMs: options.maxLatencyMs,
        minThroughputKbps: options.minThroughputKbps,
        verifySegment: options.verifySegment,
      });

      let list = probedByChannel.get(item.channelId);
      if (!list) {
        list = [];
        probedByChannel.set(item.channelId, list);
      }
      list.push({
        probe,
        affinityScore: item.affinityScore,
        fromSeed: item.fromSeed,
      });

      if (probe.alive) {
        foundChannelIds.add(item.channelId);
        const effHeight = resolveEffectiveHeight(probe.entry, probe.resolutionHeight);
        if (
          item.affinityScore >= 2 &&
          effHeight !== undefined &&
          effHeight >= 1080 &&
          probe.format === "hls"
        ) {
          let hosts = fastHdHostsByChannel.get(item.channelId);
          if (!hosts) {
            hosts = new Set<string>();
            fastHdHostsByChannel.set(item.channelId, hosts);
          }
          hosts.add(extractHostnameKey(probe.entry.url));
          const channelMaxSources =
            maxSourcesByChannel.get(item.channelId) ?? DEFAULT_MAX_SOURCES_PER_CHANNEL;
          if (hosts.size >= channelMaxSources) {
            earlyStoppedChannels.add(item.channelId);
          }
        }
      }

      completedProbes += 1;
      deps.onProgress?.(completedProbes, probeQueue.length, foundChannelIds.size);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const finalEntries: RawM3uEntry[] = [];
  const missingChannels: Array<{ id: string; name: string; group: string }> = [];
  let foundTotal = 0;
  let foundHd = 0;
  let foundSd = 0;
  let foundUnknownQuality = 0;
  let keptFromPrevious = 0;
  let replacedDead = 0;
  let upgradedToHd = 0;

  for (const channel of catalog.channels) {
    const probed = probedByChannel.get(channel.id) ?? [];
    const channelMaxSources =
      maxSourcesByChannel.get(channel.id) ?? DEFAULT_MAX_SOURCES_PER_CHANNEL;
    const winners = selectTopCandidates(probed, channelMaxSources);
    if (winners.length === 0) {
      missingChannels.push({ id: channel.id, name: channel.name, group: channel.group });
      continue;
    }

    foundTotal += 1;
    const winner = winners[0];

    if (isHdTier(winner.tier)) {
      foundHd += 1;
    } else if (winner.tier === "sd") {
      foundSd += 1;
    } else {
      foundUnknownQuality += 1;
    }

    const prevUrl = previousUrlByChannel.get(channel.id);
    if (prevUrl) {
      const prevProbe = probed.find((item) => item.probe.entry.url === prevUrl);
      if (winner.candidate.probe.entry.url === prevUrl) {
        keptFromPrevious += 1;
      } else if (!prevProbe || !prevProbe.probe.alive) {
        replacedDead += 1;
      } else {
        const prevHeight = resolveEffectiveHeight(
          prevProbe.probe.entry,
          prevProbe.probe.resolutionHeight,
        );
        const prevTier = classifyQualityTier(prevHeight);
        if (
          isHdTier(winner.tier) &&
          qualityTierRank(winner.tier) > qualityTierRank(prevTier)
        ) {
          upgradedToHd += 1;
        }
      }
    }

    for (const rankedWinner of winners) {
      finalEntries.push(buildCanonicalOutputEntry(channel, rankedWinner));
    }
  }

  const previousCount = countUniqueChannels(previousEntries);
  const totalSources = finalEntries.length;

  if (!options.force && previousCount > 0) {
    if (foundTotal === 0) {
      throw new Error(
        `Safety guardrail aborted overwrite: 0 alive channels found (previous playlist had ${previousCount}). Re-run with --force to override.`,
      );
    }
    if (
      previousCount >= MIN_CHANNELS_FOR_RATIO_GUARD &&
      foundTotal / previousCount < options.minSurvivalRatio
    ) {
      const pct = ((foundTotal / previousCount) * 100).toFixed(1);
      const minPct = (options.minSurvivalRatio * 100).toFixed(0);
      throw new Error(
        `Safety guardrail aborted overwrite: only ${foundTotal}/${previousCount} channels survived (${pct}% < ${minPct}%). Re-run with --force to override.`,
      );
    }
  }

  await writeFileAtomically(outputPath, serializeM3u(finalEntries));

  const summary: MaintainSummary = {
    timestamp: new Date().toISOString(),
    catalogPath,
    output: outputPath,
    ...(reportPath ? { reportPath } : {}),
    playlistsDiscovered,
    playlistsLoaded,
    rawCandidates,
    matchedCandidates,
    probedCandidates,
    catalogTotal: catalog.channels.length,
    foundTotal,
    totalSources,
    foundHd,
    foundSd,
    foundUnknownQuality,
    keptFromPrevious,
    replacedDead,
    upgradedToHd,
    missingCount: missingChannels.length,
    missingChannels,
    durationMs: Date.now() - startedAt,
    warnings,
  };

  if (reportPath) {
    await writeFileAtomically(reportPath, `${JSON.stringify(summary, null, 2)}\n`);
  }

  return summary;
}
