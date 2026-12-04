import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveGitHubToken } from "@/lib/live-tv/discovery/github-helpers";
import {
  DEFAULT_BREAKER_MIN_SAMPLES,
  PlaylistCircuitBreaker,
  interleavePlaylistEntries,
  type PlaylistBucket,
  type TaggedPlaylistEntry,
} from "@/lib/live-tv/discovery/playlist-sampler";
import {
  DiscoveryRegistry,
  createDefaultDiscoveryRegistry,
} from "@/lib/live-tv/discovery/registry";
import {
  DEFAULT_DISCOVERY_DAYS,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_PLAYLIST_BYTES,
  DEFAULT_MAX_REPOS,
  type DiscoveredPlaylist,
} from "@/lib/live-tv/discovery/types";
import { parseM3u } from "@/lib/live-tv/parser";
import { probeChannel } from "@/lib/live-tv/prober";
import { isRadioEntry } from "@/lib/live-tv/radio-filter";
import { serializeM3u } from "@/lib/live-tv/serializer";
import type {
  ChannelProbeResult,
  ChannelProbeStatus,
  RawM3uEntry,
} from "@/lib/live-tv/types";
import { BROWSER_UA } from "@/utils/browser";

const DEFAULT_MAX_CHANNELS = 400;
const DEFAULT_CONCURRENCY = 12;
const DEFAULT_TIMEOUT_MS = 6_000;
const DEFAULT_MAX_LATENCY_MS = 4_500;
const DEFAULT_DOWNLOAD_CONCURRENCY = 6;
const DEFAULT_OUTPUT = "discovered.clean.m3u";
const M3U_MARKER_PATTERN = /#EXTM3U|#EXTINF/i;

export interface DiscoverCliOptions {
  query: string;
  days: number;
  filter?: string;
  output: string;
  maxRepos: number;
  maxFiles: number;
  maxChannels: number;
  concurrency: number;
  timeoutMs: number;
  maxLatencyMs?: number;
  breakerThreshold: number;
  verifySegment: boolean;
  hlsOnly: boolean;
  includeRadio: boolean;
  skipClean: boolean;
  token?: string;
  help: boolean;
}

export interface DiscoverSummary {
  query: string;
  output: string;
  playlistsDiscovered: number;
  playlistsLoaded: number;
  rawChannels: number;
  radioSkipped: number;
  filteredChannels: number;
  circuitBrokenPlaylists: string[];
  circuitSkippedChannels: number;
  probedChannels: number;
  alive: number;
  aliveByFormat: { hls: number; mpegts: number };
  dead: number;
  durationMs: number;
  byStatus: Record<ChannelProbeStatus, number>;
  warnings: string[];
}

export interface DiscoverDependencies {
  registry?: DiscoveryRegistry;
  fetchFn?: typeof fetch;
  maxPlaylistBytes?: number;
  onProgress?: (completed: number, total: number, aliveSoFar: number) => void;
}

export const USAGE_TEXT = [
  "Usage: npm run live:discover -- [options]",
  "",
  "Options:",
  "  -q, --query <text>       Search keywords for GitHub IPTV repos/files (e.g. \"latino\")",
  `  -d, --days <n>           Only repos pushed in the last N days (default: ${DEFAULT_DISCOVERY_DAYS})`,
  "  -f, --filter <regex>     Case-insensitive regex filter on channel name or group",
  `  -o, --output <path>      Output .m3u file path (default: ${DEFAULT_OUTPUT})`,
  `      --max-repos <n>      Maximum GitHub repositories to inspect (default: ${DEFAULT_MAX_REPOS})`,
  `      --max-files <n>      Maximum playlist files to download (default: ${DEFAULT_MAX_FILES})`,
  `      --max-channels <n>   Maximum deduplicated channels to probe (default: ${DEFAULT_MAX_CHANNELS})`,
  `  -c, --concurrency <n>    Concurrent channel probes (default: ${DEFAULT_CONCURRENCY})`,
  `  -t, --timeout <ms>       Per-channel probe timeout in ms (default: ${DEFAULT_TIMEOUT_MS})`,
  `      --max-latency <ms>   Reject channels slower than N ms (default: ${DEFAULT_MAX_LATENCY_MS})`,
  "      --no-max-latency     Disable latency filter",
  `      --breaker-threshold  Skip rest of a playlist after N dead in a row (default: ${DEFAULT_BREAKER_MIN_SAMPLES})`,
  "      --hls-only           Keep only HLS (.m3u8) streams",
  "      --include-radio      Keep radio stations (ignored by default)",
  "      --no-verify-segment  Skip downloading the first media segment",
  "      --skip-clean         Write merged/deduplicated playlist without probing",
  "      --token <token>      GitHub token (defaults to GITHUB_TOKEN env var)",
  "  -h, --help               Show this help message",
].join("\n");

function compileFilterRegex(pattern: string | undefined): RegExp | undefined {
  if (!pattern) return undefined;
  try {
    return new RegExp(pattern, "i");
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid --filter regex "${pattern}": ${message}`);
  }
}

function parseStrictPositiveInt(raw: string, flag: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid value for ${flag}: "${raw}" (expected a positive integer)`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid value for ${flag}: "${raw}" (expected a positive integer)`);
  }
  return parsed;
}

function readFlagValue(
  argv: string[],
  index: number,
  flag: string,
  inlineValue: string | undefined,
): { value: string; nextIndex: number } {
  if (inlineValue !== undefined) {
    if (inlineValue.length === 0) {
      throw new Error(`Missing value for ${flag}`);
    }
    return { value: inlineValue, nextIndex: index };
  }

  const next = argv[index + 1];
  if (next === undefined || next.length === 0 || next.startsWith("-")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return { value: next, nextIndex: index + 1 };
}

export function parseDiscoverArgs(argv: string[]): DiscoverCliOptions {
  let query = "";
  let days = DEFAULT_DISCOVERY_DAYS;
  let filter: string | undefined;
  let output = DEFAULT_OUTPUT;
  let maxRepos = DEFAULT_MAX_REPOS;
  let maxFiles = DEFAULT_MAX_FILES;
  let maxChannels = DEFAULT_MAX_CHANNELS;
  let concurrency = DEFAULT_CONCURRENCY;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let maxLatencyMs: number | undefined = DEFAULT_MAX_LATENCY_MS;
  let breakerThreshold = DEFAULT_BREAKER_MIN_SAMPLES;
  let verifySegment = true;
  let hlsOnly = false;
  let includeRadio = false;
  let skipClean = false;
  let token: string | undefined;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const rawArg = argv[i];
    const eqIdx = rawArg.startsWith("--") ? rawArg.indexOf("=") : -1;
    const arg = eqIdx > 0 ? rawArg.slice(0, eqIdx) : rawArg;
    const inlineValue = eqIdx > 0 ? rawArg.slice(eqIdx + 1) : undefined;

    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--query" || arg === "-q") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      query = read.value;
      i = read.nextIndex;
    } else if (arg === "--days" || arg === "-d") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      days = parseStrictPositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--filter" || arg === "-f") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      filter = read.value;
      i = read.nextIndex;
    } else if (arg === "--output" || arg === "-o") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      output = read.value;
      i = read.nextIndex;
    } else if (arg === "--max-repos") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      maxRepos = parseStrictPositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--max-files") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      maxFiles = parseStrictPositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--max-channels") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      maxChannels = parseStrictPositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--concurrency" || arg === "-c") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      concurrency = parseStrictPositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--timeout" || arg === "-t") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      timeoutMs = parseStrictPositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--max-latency") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      maxLatencyMs = parseStrictPositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--no-max-latency") {
      maxLatencyMs = undefined;
    } else if (arg === "--breaker-threshold") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      breakerThreshold = parseStrictPositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--hls-only") {
      hlsOnly = true;
    } else if (arg === "--include-radio") {
      includeRadio = true;
    } else if (arg === "--verify-segment") {
      verifySegment = true;
    } else if (arg === "--no-verify-segment") {
      verifySegment = false;
    } else if (arg === "--skip-clean") {
      skipClean = true;
    } else if (arg === "--token") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      token = read.value;
      i = read.nextIndex;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}\n\n${USAGE_TEXT}`);
    } else if (!query) {
      query = rawArg;
    }
  }

  compileFilterRegex(filter);

  return {
    query,
    days,
    filter,
    output,
    maxRepos,
    maxFiles,
    maxChannels,
    concurrency,
    timeoutMs,
    maxLatencyMs,
    breakerThreshold,
    verifySegment,
    hlsOnly,
    includeRadio,
    skipClean,
    token,
    help,
  };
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

async function downloadDiscoveredPlaylists(
  playlists: DiscoveredPlaylist[],
  fetchFn: typeof fetch,
  timeoutMs: number,
  maxBytes: number,
  warnings: string[],
): Promise<{ loadedCount: number; entries: TaggedPlaylistEntry[] }> {
  const workerCount = Math.min(DEFAULT_DOWNLOAD_CONCURRENCY, Math.max(1, playlists.length));
  const perFileBuckets: Array<PlaylistBucket | null> = new Array(playlists.length).fill(null);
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
        perFileBuckets[idx] = { sourceKey, entries: parseM3u(text) };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`Skipped ${sourceKey}: ${message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const loadedBuckets = perFileBuckets.filter(
    (bucket): bucket is PlaylistBucket => bucket !== null,
  );
  const interleaved = interleavePlaylistEntries(loadedBuckets);

  return { loadedCount: loadedBuckets.length, entries: interleaved };
}

function createEmptyStatusCounts(): Record<ChannelProbeStatus, number> {
  return {
    alive: 0,
    http_error: 0,
    timeout: 0,
    too_slow: 0,
    network_error: 0,
    not_hls: 0,
    empty_playlist: 0,
    dead_variant: 0,
    dead_segment: 0,
  };
}

export async function discoverAndCleanM3u(
  options: DiscoverCliOptions,
  deps: DiscoverDependencies = {},
): Promise<DiscoverSummary> {
  const startedAt = Date.now();
  const filterRegex = compileFilterRegex(options.filter);
  const fetchFn = deps.fetchFn ?? fetch;
  const maxPlaylistBytes = deps.maxPlaylistBytes ?? DEFAULT_MAX_PLAYLIST_BYTES;
  const registry =
    deps.registry ??
    createDefaultDiscoveryRegistry({
      fetchFn,
      maxFileBytes: maxPlaylistBytes,
    });

  const discovery = await registry.discover({
    query: options.query,
    days: options.days,
    maxRepos: options.maxRepos,
    maxFiles: options.maxFiles,
    token: options.token,
  });

  const warnings = [...discovery.warnings];
  const { loadedCount, entries: rawTagged } = await downloadDiscoveredPlaylists(
    discovery.playlists,
    fetchFn,
    options.timeoutMs,
    maxPlaylistBytes,
    warnings,
  );

  let radioSkipped = 0;
  const nonRadioTagged = options.includeRadio
    ? rawTagged
    : rawTagged.filter((item) => {
        if (isRadioEntry(item.entry)) {
          radioSkipped += 1;
          return false;
        }
        return true;
      });

  const filteredTagged = filterRegex
    ? nonRadioTagged.filter((item) =>
        filterRegex.test(`${item.entry.name} ${item.entry.group}`),
      )
    : nonRadioTagged;

  const byStatus = createEmptyStatusCounts();
  const aliveByFormat = { hls: 0, mpegts: 0 };
  const breaker = new PlaylistCircuitBreaker({
    minSamples: options.breakerThreshold,
  });
  let circuitSkippedChannels = 0;
  let probedChannels = 0;
  let finalEntries: RawM3uEntry[] = [];

  if (options.skipClean) {
    finalEntries = filteredTagged
      .slice(0, options.maxChannels)
      .map((item) => item.entry);
    finalEntries.sort((a, b) => {
      const groupCmp = a.group.localeCompare(b.group, "es");
      if (groupCmp !== 0) return groupCmp;
      return a.name.localeCompare(b.name, "es");
    });
  } else {
    const probeResults: ChannelProbeResult[] = [];
    const probeTargetTotal = Math.min(filteredTagged.length, options.maxChannels);
    const workerCount = Math.min(
      Math.max(1, options.concurrency),
      Math.max(1, probeTargetTotal),
    );
    let cursor = 0;
    let startedProbes = 0;
    let completedProbes = 0;
    let aliveSoFar = 0;

    const worker = async (): Promise<void> => {
      while (cursor < filteredTagged.length && startedProbes < options.maxChannels) {
        const item = filteredTagged[cursor];
        cursor += 1;

        if (breaker.isTripped(item.sourceKey)) {
          circuitSkippedChannels += 1;
          continue;
        }

        startedProbes += 1;
        const result = await probeChannel(item.entry, {
          fetchFn: deps.fetchFn,
          timeoutMs: options.timeoutMs,
          maxLatencyMs: options.maxLatencyMs,
          verifySegment: options.verifySegment,
          hlsOnly: options.hlsOnly,
        });

        probeResults.push(result);
        completedProbes += 1;
        if (result.alive) aliveSoFar += 1;

        const justTripped = breaker.record(item.sourceKey, result.alive);
        if (justTripped) {
          warnings.push(
            `Circuit-breaker tripped for ${item.sourceKey} (0/${options.breakerThreshold} alive); skipping remaining channels from this playlist`,
          );
        }

        deps.onProgress?.(completedProbes, probeTargetTotal, aliveSoFar);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    probedChannels = probeResults.length;

    const aliveWithLatency: Array<{ entry: RawM3uEntry; durationMs: number }> = [];
    for (const res of probeResults) {
      byStatus[res.status] += 1;
      if (res.alive) {
        aliveWithLatency.push({ entry: res.entry, durationMs: res.durationMs });
        if (res.format === "mpegts") aliveByFormat.mpegts += 1;
        else aliveByFormat.hls += 1;
      }
    }

    aliveWithLatency.sort((a, b) => {
      const groupCmp = a.entry.group.localeCompare(b.entry.group, "es");
      if (groupCmp !== 0) return groupCmp;
      if (a.durationMs !== b.durationMs) return a.durationMs - b.durationMs;
      return a.entry.name.localeCompare(b.entry.name, "es");
    });
    finalEntries = aliveWithLatency.map((item) => item.entry);
  }

  const outputPath = resolve(process.cwd(), options.output);
  await mkdir(dirname(outputPath), { recursive: true });
  const tempPath = `${outputPath}.${process.pid}.tmp`;
  try {
    await writeFile(tempPath, serializeM3u(finalEntries), "utf8");
    await rename(tempPath, outputPath);
  } catch (error: unknown) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }

  return {
    query: options.query,
    output: outputPath,
    playlistsDiscovered: discovery.playlists.length,
    playlistsLoaded: loadedCount,
    rawChannels: rawTagged.length,
    radioSkipped,
    filteredChannels: filteredTagged.length,
    circuitBrokenPlaylists: breaker.getTrippedSources(),
    circuitSkippedChannels,
    probedChannels,
    alive: finalEntries.length,
    aliveByFormat,
    dead: options.skipClean ? 0 : probedChannels - finalEntries.length,
    durationMs: Date.now() - startedAt,
    byStatus,
    warnings,
  };
}

async function runCli(): Promise<void> {
  const options = parseDiscoverArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE_TEXT);
    return;
  }

  const resolvedToken = resolveGitHubToken(options.token, process.cwd());
  if (resolvedToken) {
    options.token = resolvedToken;
  }

  console.log(
    `Discovering GitHub IPTV playlists (query="${options.query || "iptv"}", days=${options.days}, maxRepos=${options.maxRepos}, maxFiles=${options.maxFiles})...`,
  );
  console.log(
    resolvedToken
      ? "GitHub auth: GITHUB_TOKEN detected (repo + code search enabled)"
      : "GitHub auth: unauthenticated (repo search only; set GITHUB_TOKEN in .env or --token for code search)",
  );
  if (options.filter) {
    console.log(`Channel filter: /${options.filter}/i`);
  }

  let lastLoggedAt = 0;
  const summary = await discoverAndCleanM3u(options, {
    onProgress: (completed, total, aliveSoFar) => {
      const now = Date.now();
      if (completed === total || now - lastLoggedAt >= 1000) {
        lastLoggedAt = now;
        console.log(
          `  [${completed}/${total}] alive=${aliveSoFar} dead=${completed - aliveSoFar}`,
        );
      }
    },
  });

  if (summary.warnings.length > 0) {
    console.log("\nWarnings:");
    for (const warning of summary.warnings) {
      console.log(`  - ${warning}`);
    }
  }

  console.log("\nSummary:");
  console.log(
    `  Playlists:      ${summary.playlistsLoaded}/${summary.playlistsDiscovered} loaded`,
  );
  console.log(
    `  Channels found: ${summary.rawChannels} unique (${summary.radioSkipped} radio skipped, ${summary.filteredChannels} matched filter, ${summary.probedChannels} probed)`,
  );
  if (summary.circuitBrokenPlaylists.length > 0) {
    console.log(
      `  Circuit-broken: ${summary.circuitBrokenPlaylists.length} dead playlist(s) (${summary.circuitSkippedChannels} channels skipped)`,
    );
  }
  if (options.skipClean) {
    console.log(`  Written (raw):  ${summary.alive}`);
  } else {
    console.log(
      `  Alive (kept):   ${summary.alive} (hls=${summary.aliveByFormat.hls}, mpegts=${summary.aliveByFormat.mpegts})`,
    );
    console.log(`  Dead (removed): ${summary.dead}`);
    console.log(`  Breakdown:      ${JSON.stringify(summary.byStatus)}`);
  }
  console.log(`  Duration:       ${(summary.durationMs / 1000).toFixed(1)}s`);
  console.log(`  Output:         ${summary.output}`);
}

const isMainModule =
  typeof require !== "undefined" && typeof module !== "undefined"
    ? require.main === module
    : Boolean(process.argv[1]) &&
      typeof import.meta !== "undefined" &&
      Boolean(import.meta.url) &&
      pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMainModule) {
  runCli().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
