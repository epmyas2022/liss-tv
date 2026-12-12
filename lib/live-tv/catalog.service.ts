import { createHash } from "node:crypto";
import { normalizeChannelName } from "@/lib/live-tv/catalog/matcher";
import {
  loadLiveCatalogConfig,
  type CatalogChannelDef,
  type LiveCatalogConfig,
} from "@/lib/live-tv/catalog/schema";
import { parseLivePlaylistsEnv } from "@/lib/live-tv/env-config";
import { parseM3u } from "@/lib/live-tv/parser";
import {
  createDefaultSourceRegistry,
  type PlaylistSourceRegistry,
} from "@/lib/live-tv/sources/registry";
import { matchSportsSourceToCatalogChannel } from "@/lib/live-tv/sports/channel-matcher";
import {
  SPORTS_EVENTS_GROUP,
  sportsLiveService,
  type SportsLiveService,
} from "@/lib/live-tv/sports/service";
import type { LiveSportsEvent, SportsSourceRef } from "@/lib/live-tv/sports/types";
import type {
  LiveCatalogResult,
  LiveChannel,
  LiveStreamHint,
  PlaylistConfigEntry,
  PublicLiveChannel,
  PublicLiveChannelSource,
} from "@/lib/live-tv/types";

export const LIVE_STREAM_BASE_PATH = "/api/live/stream";
const DEPORTES_GROUP_NORMALIZED = "deportes";
const RESURRECTED_CHANNEL_PREFIX = "resurrected:";

export type SportsCatalogBridge = Pick<
  SportsLiveService,
  "getActiveEvents" | "getSourceRefById"
>;

export interface LiveCatalogServiceOptions {
  registry?: PlaylistSourceRegistry;
  getConfig?: () => PlaylistConfigEntry[];
  sportsService?: SportsCatalogBridge;
  loadCatalogConfig?: () => Promise<LiveCatalogConfig>;
}

interface GroupedPublicChannelEntry {
  channel: PublicLiveChannel;
  tvgIds: Set<string>;
}

function buildChannelId(streamUrl: string): string {
  return createHash("sha256").update(streamUrl).digest("hex").slice(0, 16);
}

function inferStreamHint(streamUrl: string): LiveStreamHint {
  try {
    const pathname = new URL(streamUrl).pathname.toLowerCase();
    if (pathname.endsWith(".m3u8")) return "hls";
    if (pathname.endsWith(".ts")) return "mpegts";
  } catch {
    if (streamUrl.toLowerCase().includes(".m3u8")) return "hls";
  }
  return "auto";
}

function toPublicSource(channel: LiveChannel): PublicLiveChannelSource {
  return {
    id: channel.id,
    playbackUrl: `${LIVE_STREAM_BASE_PATH}?channelId=${encodeURIComponent(channel.id)}`,
    streamHint: inferStreamHint(channel.streamUrl),
  };
}

function toDynamicPublicSource(source: SportsSourceRef): PublicLiveChannelSource {
  return {
    id: source.id,
    playbackUrl: `${LIVE_STREAM_BASE_PATH}?channelId=${encodeURIComponent(source.id)}`,
    streamHint: "hls",
    label: source.label,
    isDynamic: true,
  };
}

function appendUniqueSource(
  sources: PublicLiveChannelSource[],
  candidate: PublicLiveChannelSource,
): void {
  if (sources.some((existing) => existing.id === candidate.id)) {
    return;
  }
  sources.push(candidate);
}

function buildPublicChannelGroupKey(channel: LiveChannel): string {
  const normalizedGroup = channel.group.trim().toLowerCase();
  const normalizedTvgId = channel.tvgId?.trim().toLowerCase();
  if (normalizedTvgId) {
    return `id:${normalizedTvgId}::${normalizedGroup}`;
  }
  return `name:${channel.name.trim().toLowerCase()}::${normalizedGroup}`;
}

function groupPublicChannels(channels: LiveChannel[]): GroupedPublicChannelEntry[] {
  const grouped: GroupedPublicChannelEntry[] = [];
  const byKey = new Map<string, GroupedPublicChannelEntry>();

  for (const channel of channels) {
    const source = toPublicSource(channel);
    const key = buildPublicChannelGroupKey(channel);
    const normalizedTvgId = channel.tvgId?.trim().toLowerCase();
    const existing = byKey.get(key);

    if (existing) {
      if (!existing.channel.logo && channel.logo) {
        existing.channel.logo = channel.logo;
      }
      if (normalizedTvgId) {
        existing.tvgIds.add(normalizedTvgId);
      }
      existing.channel.sources.push(source);
      continue;
    }

    const publicChannel: PublicLiveChannel = {
      id: source.id,
      number: grouped.length + 1,
      name: channel.name,
      group: channel.group,
      logo: channel.logo,
      playbackUrl: source.playbackUrl,
      streamHint: source.streamHint,
      sources: [source],
    };
    const entry: GroupedPublicChannelEntry = {
      channel: publicChannel,
      tvgIds: normalizedTvgId ? new Set([normalizedTvgId]) : new Set(),
    };
    byKey.set(key, entry);
    grouped.push(entry);
  }

  return grouped;
}

function buildLiveEventChannels(events: LiveSportsEvent[]): PublicLiveChannel[] {
  const result: PublicLiveChannel[] = [];

  for (const event of events) {
    if (event.sources.length === 0) {
      continue;
    }

    const sources: PublicLiveChannelSource[] = [];
    for (const source of event.sources) {
      appendUniqueSource(sources, toDynamicPublicSource(source));
    }
    if (sources.length === 0) {
      continue;
    }

    result.push({
      id: event.id,
      number: 0,
      name: event.title,
      group: SPORTS_EVENTS_GROUP,
      logo: event.logo ?? null,
      playbackUrl: sources[0].playbackUrl,
      streamHint: sources[0].streamHint,
      sources,
      ...(event.startsAt ? { startsAt: event.startsAt } : {}),
      isDynamic: true,
    });
  }

  return result;
}

function findExistingDeportesEntry(
  groupedEntries: GroupedPublicChannelEntry[],
  matched: CatalogChannelDef,
): GroupedPublicChannelEntry | undefined {
  const matchedId = matched.id.trim().toLowerCase();
  const matchedNormalizedName = normalizeChannelName(matched.name);

  return groupedEntries.find((entry) => {
    if (entry.channel.group.trim().toLowerCase() !== DEPORTES_GROUP_NORMALIZED) {
      return false;
    }
    if (entry.tvgIds.has(matchedId)) {
      return true;
    }
    return normalizeChannelName(entry.channel.name) === matchedNormalizedName;
  });
}

function mergeSportsIntoDeportesChannels(
  events: LiveSportsEvent[],
  groupedEntries: GroupedPublicChannelEntry[],
  catalogConfig: LiveCatalogConfig,
): PublicLiveChannel[] {
  const resurrectedByCatalogId = new Map<string, PublicLiveChannel>();
  const resurrectedChannels: PublicLiveChannel[] = [];

  for (const event of events) {
    for (const source of event.sources) {
      const matched = matchSportsSourceToCatalogChannel(source, catalogConfig);
      if (!matched) {
        continue;
      }

      const dynamicSource = toDynamicPublicSource(source);
      const existingEntry = findExistingDeportesEntry(groupedEntries, matched);
      if (existingEntry) {
        appendUniqueSource(existingEntry.channel.sources, dynamicSource);
        continue;
      }

      const existingResurrected = resurrectedByCatalogId.get(matched.id);
      if (existingResurrected) {
        appendUniqueSource(existingResurrected.sources, dynamicSource);
        continue;
      }

      const resurrected: PublicLiveChannel = {
        id: `${RESURRECTED_CHANNEL_PREFIX}${matched.id}`,
        number: 0,
        name: matched.name,
        group: matched.group,
        logo: matched.logo ?? null,
        playbackUrl: dynamicSource.playbackUrl,
        streamHint: dynamicSource.streamHint,
        sources: [dynamicSource],
        isDynamic: true,
      };
      resurrectedByCatalogId.set(matched.id, resurrected);
      resurrectedChannels.push(resurrected);
    }
  }

  return resurrectedChannels;
}

function renumberChannels(channels: PublicLiveChannel[]): PublicLiveChannel[] {
  for (let i = 0; i < channels.length; i += 1) {
    channels[i].number = i + 1;
  }
  return channels;
}

function toDynamicLiveChannel(source: SportsSourceRef): LiveChannel {
  return {
    id: source.id,
    number: 0,
    name: source.channelHint || source.label,
    group: SPORTS_EVENTS_GROUP,
    logo: null,
    playlistId: source.providerId,
    playlistName: source.providerId,
    streamUrl: "",
    headers: {},
    isDynamic: true,
  };
}

export class LiveCatalogService {
  private readonly registry: PlaylistSourceRegistry;
  private readonly getConfig: () => PlaylistConfigEntry[];
  private readonly sportsService?: SportsCatalogBridge;
  private readonly loadCatalogConfigFn: () => Promise<LiveCatalogConfig>;
  private cachedCatalogConfigPromise: Promise<LiveCatalogConfig> | null = null;

  constructor(options: LiveCatalogServiceOptions = {}) {
    this.registry = options.registry ?? createDefaultSourceRegistry();
    this.getConfig =
      options.getConfig ?? (() => parseLivePlaylistsEnv(process.env.LIVE_PLAYLISTS));
    this.sportsService =
      options.sportsService ??
      (options.registry || options.getConfig ? undefined : sportsLiveService);
    this.loadCatalogConfigFn =
      options.loadCatalogConfig ??
      (async () => (await loadLiveCatalogConfig()).config);
  }

  private getCatalogConfig(): Promise<LiveCatalogConfig> {
    if (!this.cachedCatalogConfigPromise) {
      this.cachedCatalogConfigPromise = this.loadCatalogConfigFn().catch(
        (error: unknown) => {
          this.cachedCatalogConfigPromise = null;
          throw error;
        },
      );
    }
    return this.cachedCatalogConfigPromise;
  }

  public async getCatalog(): Promise<{
    channels: LiveChannel[];
    partialErrors: string[];
  }> {
    const descriptors = this.getConfig();
    if (descriptors.length === 0) {
      return { channels: [], partialErrors: [] };
    }

    const loadResults = await Promise.allSettled(
      descriptors.map(async (descriptor) => ({
        descriptor,
        content: await this.registry.load(descriptor),
      })),
    );

    const channels: LiveChannel[] = [];
    const partialErrors: string[] = [];
    const seenUrls = new Set<string>();
    let nextNumber = 1;

    for (let i = 0; i < loadResults.length; i += 1) {
      const outcome = loadResults[i];
      const descriptor = descriptors[i];

      if (outcome.status === "rejected") {
        const message =
          outcome.reason instanceof Error
            ? outcome.reason.message
            : String(outcome.reason);
        partialErrors.push(`${descriptor.name}: ${message}`);
        continue;
      }

      const entries = parseM3u(outcome.value.content);
      for (const entry of entries) {
        if (seenUrls.has(entry.url)) {
          continue;
        }
        seenUrls.add(entry.url);

        channels.push({
          id: buildChannelId(entry.url),
          number: nextNumber,
          name: entry.name,
          group: entry.group,
          logo: entry.logo ?? null,
          tvgId: entry.tvgId,
          playlistId: descriptor.id,
          playlistName: descriptor.name,
          streamUrl: entry.url,
          headers: entry.headers,
        });
        nextNumber += 1;
      }
    }

    return { channels, partialErrors };
  }

  public async getPublicCatalog(): Promise<LiveCatalogResult> {
    const { channels, partialErrors } = await this.getCatalog();
    const groupedEntries = groupPublicChannels(channels);

    let eventChannels: PublicLiveChannel[] = [];
    let resurrectedChannels: PublicLiveChannel[] = [];

    if (this.sportsService) {
      try {
        const sportsResult = await this.sportsService.getActiveEvents();
        if (sportsResult.errors.length > 0) {
          partialErrors.push(...sportsResult.errors);
        }

        if (sportsResult.events.length > 0) {
          eventChannels = buildLiveEventChannels(sportsResult.events);
          try {
            const catalogConfig = await this.getCatalogConfig();
            resurrectedChannels = mergeSportsIntoDeportesChannels(
              sportsResult.events,
              groupedEntries,
              catalogConfig,
            );
          } catch (configError: unknown) {
            const message =
              configError instanceof Error ? configError.message : String(configError);
            partialErrors.push(`Sports catalog config: ${message}`);
          }
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        partialErrors.push(`Sports events: ${message}`);
      }
    }

    const merged = renumberChannels([
      ...eventChannels,
      ...groupedEntries.map((entry) => entry.channel),
      ...resurrectedChannels,
    ]);

    return {
      channels: merged,
      partialErrors,
    };
  }

  public async getChannelById(channelId: string): Promise<LiveChannel | null> {
    if (!channelId) {
      return null;
    }
    const { channels } = await this.getCatalog();
    const m3uChannel = channels.find((channel) => channel.id === channelId);
    if (m3uChannel) {
      return m3uChannel;
    }

    if (!this.sportsService) {
      return null;
    }

    try {
      const source = await this.sportsService.getSourceRefById(channelId);
      if (source) {
        return toDynamicLiveChannel(source);
      }

      const { events } = await this.sportsService.getActiveEvents();

      if (channelId.startsWith(RESURRECTED_CHANNEL_PREFIX)) {
        const targetCatalogId = channelId.slice(RESURRECTED_CHANNEL_PREFIX.length);
        if (!targetCatalogId) {
          return null;
        }
        const catalogConfig = await this.getCatalogConfig();
        for (const event of events) {
          for (const eventSource of event.sources) {
            const matched = matchSportsSourceToCatalogChannel(
              eventSource,
              catalogConfig,
            );
            if (matched && matched.id === targetCatalogId) {
              return toDynamicLiveChannel(eventSource);
            }
          }
        }
        return null;
      }

      const matchedEvent = events.find(
        (event) => event.id === channelId && event.sources.length > 0,
      );
      if (matchedEvent) {
        return toDynamicLiveChannel(matchedEvent.sources[0]);
      }
    } catch {
      return null;
    }

    return null;
  }
}

export function createLiveCatalogService(
  options: LiveCatalogServiceOptions = {},
): LiveCatalogService {
  return new LiveCatalogService(options);
}

export const liveCatalogService = createLiveCatalogService();
