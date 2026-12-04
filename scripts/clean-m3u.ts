import { rename, writeFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseM3u } from "@/lib/live-tv/parser";
import { probeChannels } from "@/lib/live-tv/prober";
import { filterOutRadioEntries } from "@/lib/live-tv/radio-filter";
import { serializeM3u } from "@/lib/live-tv/serializer";
import { createDefaultSourceRegistry } from "@/lib/live-tv/sources/registry";
import type { ChannelProbeStatus, RawM3uEntry } from "@/lib/live-tv/types";

export interface CleanCliOptions {
  input: string;
  output: string;
  concurrency: number;
  timeoutMs: number;
  maxLatencyMs?: number;
  verifySegment: boolean;
  hlsOnly?: boolean;
  includeRadio?: boolean;
  expandNested: boolean;
  preserveOrder: boolean;
  reportPath?: string;
}

export interface CleanSummary {
  input: string;
  output: string;
  total: number;
  radioSkipped: number;
  alive: number;
  aliveByFormat: { hls: number; mpegts: number };
  dead: number;
  durationMs: number;
  byStatus: Record<ChannelProbeStatus, number>;
}

const NESTED_M3U_PATTERN = /\.m3u(\?.*)?$/i;

function deriveDefaultOutput(input: string): string {
  if (/^https?:\/\//i.test(input)) {
    try {
      const pathname = new URL(input).pathname;
      const base = basename(pathname, extname(pathname)) || "canales";
      return `${base}.clean.m3u`;
    } catch {
      return "canales.clean.m3u";
    }
  }
  const base = basename(input, extname(input)) || "canales";
  return `${base}.clean.m3u`;
}

export function parseCliArgs(argv: string[]): CleanCliOptions {
  let input = "";
  let output = "";
  let concurrency = 12;
  let timeoutMs = 6_000;
  let maxLatencyMs: number | undefined = 4_500;
  let verifySegment = true;
  let hlsOnly = false;
  let includeRadio = false;
  let expandNested = false;
  let preserveOrder = false;
  let reportPath: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--input" || arg === "-i") {
      input = argv[++i] ?? "";
    } else if (arg === "--output" || arg === "-o") {
      output = argv[++i] ?? "";
    } else if (arg === "--concurrency" || arg === "-c") {
      const parsed = Number.parseInt(argv[++i] ?? "", 10);
      if (Number.isFinite(parsed) && parsed > 0) concurrency = parsed;
    } else if (arg === "--timeout" || arg === "-t") {
      const parsed = Number.parseInt(argv[++i] ?? "", 10);
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed;
    } else if (arg === "--max-latency") {
      const parsed = Number.parseInt(argv[++i] ?? "", 10);
      if (Number.isFinite(parsed) && parsed > 0) maxLatencyMs = parsed;
    } else if (arg === "--no-max-latency") {
      maxLatencyMs = undefined;
    } else if (arg === "--verify-segment") {
      verifySegment = true;
    } else if (arg === "--no-verify-segment") {
      verifySegment = false;
    } else if (arg === "--hls-only") {
      hlsOnly = true;
    } else if (arg === "--include-radio") {
      includeRadio = true;
    } else if (arg === "--expand-nested") {
      expandNested = true;
    } else if (arg === "--preserve-order") {
      preserveOrder = true;
    } else if (arg === "--report") {
      reportPath = argv[++i] ?? undefined;
    } else if (!arg.startsWith("-") && !input) {
      input = arg;
    }
  }

  if (!input) {
    throw new Error(
      "Usage: npm run live:clean -- --input <url-or-file> [--output <file>] [--concurrency 12] [--timeout 6000] [--max-latency 4500] [--no-max-latency] [--no-verify-segment] [--hls-only] [--include-radio] [--expand-nested] [--preserve-order] [--report <json>]",
    );
  }

  return {
    input,
    output: output || deriveDefaultOutput(input),
    concurrency,
    timeoutMs,
    maxLatencyMs,
    verifySegment,
    hlsOnly,
    includeRadio,
    expandNested,
    preserveOrder,
    reportPath,
  };
}

async function expandNestedPlaylists(
  entries: RawM3uEntry[],
  timeoutMs: number,
): Promise<RawM3uEntry[]> {
  const registry = createDefaultSourceRegistry({ remote: { ttlMs: 0, timeoutMs } });
  const expanded: RawM3uEntry[] = [];
  const seenUrls = new Set<string>();

  for (const entry of entries) {
    if (NESTED_M3U_PATTERN.test(entry.url) && !entry.url.toLowerCase().includes(".m3u8")) {
      try {
        const text = await registry.load({
          id: "nested",
          name: entry.name,
          source: entry.url,
        });
        const nestedEntries = parseM3u(text);
        for (const nested of nestedEntries) {
          if (seenUrls.has(nested.url)) continue;
          seenUrls.add(nested.url);
          expanded.push(nested);
        }
      } catch {
        // Ignore unreachable nested playlists during expansion
      }
      continue;
    }

    if (seenUrls.has(entry.url)) continue;
    seenUrls.add(entry.url);
    expanded.push(entry);
  }

  return expanded;
}

export async function cleanM3uPlaylist(
  options: CleanCliOptions,
  onProgress?: (completed: number, total: number, aliveSoFar: number) => void,
): Promise<CleanSummary> {
  const startedAt = Date.now();
  const registry = createDefaultSourceRegistry({
    remote: { ttlMs: 0, timeoutMs: Math.max(options.timeoutMs, 10_000) },
  });

  const rawContent = await registry.load({
    id: "cli-input",
    name: "CLI Input",
    source: options.input,
  });

  let entries = parseM3u(rawContent);
  if (options.expandNested) {
    entries = await expandNestedPlaylists(entries, options.timeoutMs);
  }

  const radioResult = options.includeRadio
    ? { entries, radioSkipped: 0 }
    : filterOutRadioEntries(entries);
  entries = radioResult.entries;

  let aliveSoFar = 0;
  const probeResults = await probeChannels(entries, {
    concurrency: options.concurrency,
    timeoutMs: options.timeoutMs,
    maxLatencyMs: options.maxLatencyMs,
    verifySegment: options.verifySegment,
    hlsOnly: options.hlsOnly ?? false,
    onProgress: (completed, total, result) => {
      if (result.alive) aliveSoFar += 1;
      onProgress?.(completed, total, aliveSoFar);
    },
  });

  const byStatus: Record<ChannelProbeStatus, number> = {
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

  const aliveByFormat = { hls: 0, mpegts: 0 };
  const aliveWithLatency: Array<{ entry: RawM3uEntry; durationMs: number }> = [];
  for (const res of probeResults) {
    byStatus[res.status] += 1;
    if (res.alive) {
      aliveWithLatency.push({ entry: res.entry, durationMs: res.durationMs });
      if (res.format === "mpegts") aliveByFormat.mpegts += 1;
      else aliveByFormat.hls += 1;
    }
  }

  if (!options.preserveOrder) {
    aliveWithLatency.sort((a, b) => {
      const groupCmp = a.entry.group.localeCompare(b.entry.group, "es");
      if (groupCmp !== 0) return groupCmp;
      if (a.durationMs !== b.durationMs) return a.durationMs - b.durationMs;
      return a.entry.name.localeCompare(b.entry.name, "es");
    });
  }
  const aliveEntries = aliveWithLatency.map((item) => item.entry);

  const outputPath = resolve(process.cwd(), options.output);
  const tempPath = `${outputPath}.tmp`;
  await writeFile(tempPath, serializeM3u(aliveEntries), "utf8");
  await rename(tempPath, outputPath);

  const summary: CleanSummary = {
    input: options.input,
    output: outputPath,
    total: probeResults.length,
    radioSkipped: radioResult.radioSkipped,
    alive: aliveEntries.length,
    aliveByFormat,
    dead: probeResults.length - aliveEntries.length,
    durationMs: Date.now() - startedAt,
    byStatus,
  };

  if (options.reportPath) {
    const reportDest = resolve(process.cwd(), options.reportPath);
    await writeFile(reportDest, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  }

  return summary;
}

async function runCli(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  console.log(`Cleaning M3U playlist: ${options.input}`);
  console.log(
    `Options: concurrency=${options.concurrency}, timeout=${options.timeoutMs}ms, verifySegment=${options.verifySegment}`,
  );

  let lastLoggedAt = 0;
  const summary = await cleanM3uPlaylist(options, (completed, total, aliveSoFar) => {
    const now = Date.now();
    if (completed === total || now - lastLoggedAt >= 1000) {
      lastLoggedAt = now;
      console.log(
        `  [${completed}/${total}] alive=${aliveSoFar} dead=${completed - aliveSoFar}`,
      );
    }
  });

  console.log("\nSummary:");
  console.log(`  Total channels: ${summary.total}`);
  if (summary.radioSkipped > 0) {
    console.log(`  Radio skipped:  ${summary.radioSkipped}`);
  }
  console.log(
    `  Alive (kept):   ${summary.alive} (hls=${summary.aliveByFormat.hls}, mpegts=${summary.aliveByFormat.mpegts})`,
  );
  console.log(`  Dead (removed): ${summary.dead}`);
  console.log(`  Breakdown:      ${JSON.stringify(summary.byStatus)}`);
  console.log(`  Duration:       ${(summary.durationMs / 1000).toFixed(1)}s`);
  console.log(`  Clean output:   ${summary.output}`);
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
