import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  maintainLiveCatalog,
  type MaintainOptions,
} from "@/lib/live-tv/catalog/maintainer";
import { resolveGitHubToken } from "@/lib/live-tv/discovery/github-helpers";

const DEFAULT_OUTPUT = "data/canales.m3u";
const DEFAULT_REPORT = "data/live-maintenance-report.json";
const DEFAULT_CONCURRENCY = 16;
const DEFAULT_TIMEOUT_MS = 7_500;
const DEFAULT_MAX_LATENCY_MS = 6_000;
const DEFAULT_MIN_THROUGHPUT_KBPS = 800;
const DEFAULT_MAX_CANDIDATES_PER_CHANNEL = 25;
const DEFAULT_MAX_SOURCES_PER_CHANNEL = 3;
const DEFAULT_MIN_SURVIVAL_RATIO = 0.3;

export interface MaintainCliOptions extends MaintainOptions {
  help: boolean;
}

export const USAGE_TEXT = [
  "Usage: npm run live:maintain -- [options]",
  "",
  "Maintains a single consolidated, deduplicated, fluidity-first Latino/El Salvador M3U playlist",
  "driven by data/live-catalog.json (falling back to config/live-catalog.default.json).",
  "Recommended schedule: run via cron every 6-12h with GITHUB_TOKEN set for full discovery.",
  "",
  "Options:",
  "      --catalog <path>           Path to live-catalog JSON (default: data/live-catalog.json -> config/live-catalog.default.json)",
  `  -o, --output <path>            Consolidated output .m3u file (default: ${DEFAULT_OUTPUT})`,
  `      --report <path>            JSON summary report path (default: ${DEFAULT_REPORT})`,
  "      --no-report                Disable writing JSON report",
  "      --seed-dir <dir>           Extra directory of legacy .m3u files to ingest as seed candidates",
  "      --clean-only               Probe only existing/seed channels without remote discovery",
  "      --force                    Bypass empty/degradation overwrite protection",
  `      --min-survival-ratio <n>   Minimum survival ratio vs previous playlist (0..1, default: ${DEFAULT_MIN_SURVIVAL_RATIO})`,
  `      --max-candidates <n>       Max candidates to probe per catalog channel (default: ${DEFAULT_MAX_CANDIDATES_PER_CHANNEL})`,
  `      --max-sources <n>          Max backup signals to keep per channel (default: ${DEFAULT_MAX_SOURCES_PER_CHANNEL})`,
  `  -c, --concurrency <n>          Concurrent channel probes (default: ${DEFAULT_CONCURRENCY})`,
  `  -t, --timeout <ms>             Per-channel probe timeout in ms (default: ${DEFAULT_TIMEOUT_MS})`,
  `      --max-latency <ms>         Reject channels slower than N ms (default: ${DEFAULT_MAX_LATENCY_MS})`,
  "      --no-max-latency           Disable latency filter",
  `      --min-throughput <kbps>    Reject streams slower than N kbps (default: ${DEFAULT_MIN_THROUGHPUT_KBPS})`,
  "      --no-min-throughput        Disable minimum throughput filter",
  "      --no-verify-segment        Skip downloading the first media segment",
  "      --token <token>            GitHub token (defaults to GITHUB_TOKEN env var / .env.local)",
  "  -h, --help                     Show this help message",
].join("\n");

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

function parsePositiveInt(raw: string, flag: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid value for ${flag}: "${raw}" (expected a positive integer)`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid value for ${flag}: "${raw}" (expected a positive integer)`);
  }
  return parsed;
}

function parseRatio(raw: string, flag: string): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new Error(`Invalid value for ${flag}: "${raw}" (expected a number between 0 and 1)`);
  }
  return parsed;
}

export function parseMaintainArgs(argv: string[]): MaintainCliOptions {
  let catalogPath: string | undefined;
  let output = DEFAULT_OUTPUT;
  let reportPath: string | undefined = DEFAULT_REPORT;
  let seedDir: string | undefined;
  let cleanOnly = false;
  let force = false;
  let minSurvivalRatio = DEFAULT_MIN_SURVIVAL_RATIO;
  let concurrency = DEFAULT_CONCURRENCY;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let maxLatencyMs: number | undefined = DEFAULT_MAX_LATENCY_MS;
  let minThroughputKbps: number | undefined = DEFAULT_MIN_THROUGHPUT_KBPS;
  let maxCandidatesPerChannel = DEFAULT_MAX_CANDIDATES_PER_CHANNEL;
  let maxSourcesPerChannel = DEFAULT_MAX_SOURCES_PER_CHANNEL;
  let verifySegment = true;
  let token: string | undefined;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const rawArg = argv[i];
    const eqIdx = rawArg.startsWith("--") ? rawArg.indexOf("=") : -1;
    const arg = eqIdx > 0 ? rawArg.slice(0, eqIdx) : rawArg;
    const inlineValue = eqIdx > 0 ? rawArg.slice(eqIdx + 1) : undefined;

    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--catalog") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      catalogPath = read.value;
      i = read.nextIndex;
    } else if (arg === "--output" || arg === "-o") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      output = read.value;
      i = read.nextIndex;
    } else if (arg === "--report") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      reportPath = read.value;
      i = read.nextIndex;
    } else if (arg === "--no-report") {
      reportPath = undefined;
    } else if (arg === "--seed-dir") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      seedDir = read.value;
      i = read.nextIndex;
    } else if (arg === "--clean-only") {
      cleanOnly = true;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--min-survival-ratio") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      minSurvivalRatio = parseRatio(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--max-candidates") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      maxCandidatesPerChannel = parsePositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--max-sources") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      maxSourcesPerChannel = parsePositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--concurrency" || arg === "-c") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      concurrency = parsePositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--timeout" || arg === "-t") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      timeoutMs = parsePositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--max-latency") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      maxLatencyMs = parsePositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--no-max-latency") {
      maxLatencyMs = undefined;
    } else if (arg === "--min-throughput") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      minThroughputKbps = parsePositiveInt(read.value, arg);
      i = read.nextIndex;
    } else if (arg === "--no-min-throughput") {
      minThroughputKbps = undefined;
    } else if (arg === "--verify-segment") {
      verifySegment = true;
    } else if (arg === "--no-verify-segment") {
      verifySegment = false;
    } else if (arg === "--token") {
      const read = readFlagValue(argv, i, arg, inlineValue);
      token = read.value;
      i = read.nextIndex;
    } else {
      throw new Error(`Unknown option: ${arg}\n\n${USAGE_TEXT}`);
    }
  }

  return {
    catalogPath,
    output,
    reportPath,
    seedDir,
    cleanOnly,
    force,
    minSurvivalRatio,
    concurrency,
    timeoutMs,
    maxLatencyMs,
    minThroughputKbps,
    maxCandidatesPerChannel,
    maxSourcesPerChannel,
    verifySegment,
    token,
    help,
  };
}

async function runCli(): Promise<void> {
  const options = parseMaintainArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE_TEXT);
    return;
  }

  const resolvedToken = resolveGitHubToken(options.token, process.cwd());
  if (resolvedToken) {
    options.token = resolvedToken;
  }

  console.log(`Maintaining curated Live TV catalog -> ${options.output}`);
  console.log(
    options.cleanOnly
      ? "Mode: clean-only (skipping remote discovery)"
      : resolvedToken
        ? "GitHub auth: GITHUB_TOKEN detected (repo + code search enabled)"
        : "GitHub auth: unauthenticated (curated URLs + repo search only)",
  );

  let lastLoggedAt = 0;
  const summary = await maintainLiveCatalog(options, {
    onProgress: (completed, total, foundChannels) => {
      const now = Date.now();
      if (completed === total || now - lastLoggedAt >= 1500) {
        lastLoggedAt = now;
        console.log(
          `  [${completed}/${total}] probed — ${foundChannels} catalog channel(s) alive so far`,
        );
      }
    },
  });

  if (summary.warnings.length > 0) {
    console.log(`\nWarnings (${summary.warnings.length}):`);
    for (const warning of summary.warnings.slice(0, 15)) {
      console.log(`  - ${warning}`);
    }
    if (summary.warnings.length > 15) {
      console.log(`  ... and ${summary.warnings.length - 15} more (see report)`);
    }
  }

  console.log("\nMaintenance Summary:");
  console.log(`  Catalog:         ${summary.catalogPath} (${summary.catalogTotal} channels)`);
  console.log(`  Playlists:       ${summary.playlistsLoaded}/${summary.playlistsDiscovered} loaded`);
  console.log(
    `  Candidates:      ${summary.rawCandidates} raw -> ${summary.matchedCandidates} matched -> ${summary.probedCandidates} probed`,
  );
  console.log(
    `  Alive channels:  ${summary.foundTotal}/${summary.catalogTotal} (${summary.totalSources} total signals; HD=${summary.foundHd}, SD=${summary.foundSd}, unknown=${summary.foundUnknownQuality})`,
  );
  console.log(
    `  Changes:         kept=${summary.keptFromPrevious}, replacedDead=${summary.replacedDead}, upgradedToHd=${summary.upgradedToHd}`,
  );
  console.log(`  Missing:         ${summary.missingCount}`);
  console.log(`  Duration:        ${(summary.durationMs / 1000).toFixed(1)}s`);
  console.log(`  Output:          ${summary.output}`);
  if (summary.reportPath) {
    console.log(`  Report:          ${summary.reportPath}`);
  }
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
