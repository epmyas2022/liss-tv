import { createHash } from "node:crypto";
import { parseLivePlaylistsEnv } from "@/lib/live-tv/env-config";
import { parseM3u } from "@/lib/live-tv/parser";
import {
  createDefaultSourceRegistry,
  type PlaylistSourceRegistry,
} from "@/lib/live-tv/sources/registry";
import type {
  LiveCatalogResult,
  LiveChannel,
  LiveStreamHint,
  PlaylistConfigEntry,
  PublicLiveChannel,
} from "@/lib/live-tv/types";

export const LIVE_STREAM_BASE_PATH = "/api/live/stream";

export interface LiveCatalogServiceOptions {
  registry?: PlaylistSourceRegistry;
  getConfig?: () => PlaylistConfigEntry[];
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

function toPublicChannel(channel: LiveChannel): PublicLiveChannel {
  return {
    id: channel.id,
    number: channel.number,
    name: channel.name,
    group: channel.group,
    logo: channel.logo,
    playbackUrl: `${LIVE_STREAM_BASE_PATH}?channelId=${encodeURIComponent(channel.id)}`,
    streamHint: inferStreamHint(channel.streamUrl),
  };
}

export class LiveCatalogService {
  private readonly registry: PlaylistSourceRegistry;
  private readonly getConfig: () => PlaylistConfigEntry[];

  constructor(options: LiveCatalogServiceOptions = {}) {
    this.registry = options.registry ?? createDefaultSourceRegistry();
    this.getConfig =
      options.getConfig ?? (() => parseLivePlaylistsEnv(process.env.LIVE_PLAYLISTS));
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
    return {
      channels: channels.map(toPublicChannel),
      partialErrors,
    };
  }

  public async getChannelById(channelId: string): Promise<LiveChannel | null> {
    if (!channelId) {
      return null;
    }
    const { channels } = await this.getCatalog();
    return channels.find((channel) => channel.id === channelId) ?? null;
  }
}

export function createLiveCatalogService(
  options: LiveCatalogServiceOptions = {},
): LiveCatalogService {
  return new LiveCatalogService(options);
}

export const liveCatalogService = createLiveCatalogService();
