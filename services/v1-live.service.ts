import {
  LIVE_STREAM_BASE_PATH,
  liveCatalogService,
} from "@/lib/live-tv/catalog.service";
import { probeChannel } from "@/lib/live-tv/prober";
import {
  SPORTS_EVENTS_GROUP,
  sportsLiveService,
} from "@/lib/live-tv/sports/service";
import type { ResolvedSportsStream } from "@/lib/live-tv/sports/types";
import { sealLiveToken } from "@/lib/live-tv/token";
import type {
  LiveCatalogResult,
  LiveChannel,
  LiveStreamFormat,
  LiveStreamHint,
  PublicLiveChannelSource,
} from "@/lib/live-tv/types";
import { V1ApiError } from "@/utils/api-v1";

const FALLBACK_LOGO_PATH = "/logo-with-background.png";
const STREAM_TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
const DYNAMIC_SOURCE_PREFIX = "sports:";

export type V1LiveStreamMode = "native" | "browser";

export interface V1LiveChannelItem {
  id: string;
  number: number;
  name: string;
  group: string;
  logo: string;
  streamHint: LiveStreamHint;
  playbackUrl: string;
  sources: PublicLiveChannelSource[];
}

export interface V1LiveChannelsResponse {
  total: number;
  page: number;
  hasMore: boolean;
  categories: string[];
  channels: V1LiveChannelItem[];
}

export interface V1LiveStreamResponse {
  channelId: string;
  number: number;
  name: string;
  group: string;
  logo: string;
  format: LiveStreamFormat;
  mimeType: string;
  url: string;
  relativeUrl: string;
  expiresAt: string;
}

export interface GetV1LiveChannelsInput {
  group?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export interface GetV1LiveChannelsDeps {
  getPublicCatalog?: () => Promise<LiveCatalogResult>;
}

export interface ResolveV1LiveStreamInput {
  channelId: string;
  mode?: V1LiveStreamMode;
  origin?: string;
}

export interface ResolveV1LiveStreamDeps {
  getChannelById?: (channelId: string) => Promise<LiveChannel | null>;
  resolveDynamicSource?: (sourceId: string) => Promise<ResolvedSportsStream | null>;
  fetchFn?: typeof fetch;
  tokenSecret?: string;
  nowMs?: number;
}

function inferFormatFromUrl(url: string): LiveStreamFormat | null {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname.endsWith(".m3u8")) return "hls";
    if (pathname.endsWith(".ts")) return "mpegts";
  } catch {
    if (url.toLowerCase().includes(".m3u8")) return "hls";
  }
  return null;
}

function formatBaseOrigin(origin?: string): string {
  const configured = process.env.APP_URL?.trim();
  const candidate = configured || origin?.trim() || "";
  if (!candidate || candidate.includes("0.0.0.0")) {
    return "";
  }
  return candidate.replace(/\/+$/, "");
}

export async function getV1LiveChannelsPayload(
  input: GetV1LiveChannelsInput = {},
  deps: GetV1LiveChannelsDeps = {},
): Promise<V1LiveChannelsResponse> {
  const getPublicCatalog =
    deps.getPublicCatalog ?? (() => liveCatalogService.getPublicCatalog());

  const { channels } = await getPublicCatalog();

  const categorySet = new Set<string>();
  for (const ch of channels) {
    categorySet.add(ch.group);
  }
  const hasSportsGroup = categorySet.delete(SPORTS_EVENTS_GROUP);
  const sortedCategories = [...categorySet].sort((a, b) => a.localeCompare(b, "es"));
  const categories = hasSportsGroup
    ? [SPORTS_EVENTS_GROUP, ...sortedCategories]
    : sortedCategories;

  const normalizedGroup = input.group?.trim().toLowerCase();
  const normalizedSearch = input.search?.trim().toLowerCase();

  let filtered = channels;
  if (normalizedGroup) {
    filtered = filtered.filter((ch) => ch.group.toLowerCase() === normalizedGroup);
  }
  if (normalizedSearch) {
    filtered = filtered.filter((ch) => {
      const paddedNum = String(ch.number).padStart(2, "0");
      return (
        ch.name.toLowerCase().includes(normalizedSearch) ||
        ch.group.toLowerCase().includes(normalizedSearch) ||
        paddedNum.includes(normalizedSearch) ||
        String(ch.number) === normalizedSearch
      );
    });
  }

  const total = filtered.length;
  const page = input.page && input.page >= 1 ? input.page : 1;
  const limit = input.limit && input.limit >= 1 ? input.limit : undefined;

  let slice = filtered;
  let hasMore = false;
  if (limit !== undefined) {
    const start = (page - 1) * limit;
    slice = filtered.slice(start, start + limit);
    hasMore = start + slice.length < total;
  }

  return {
    total,
    page,
    hasMore,
    categories,
    channels: slice.map((ch) => ({
      id: ch.id,
      number: ch.number,
      name: ch.name,
      group: ch.group,
      logo: ch.logo ?? FALLBACK_LOGO_PATH,
      streamHint: ch.streamHint,
      playbackUrl: ch.playbackUrl,
      sources:
        ch.sources && ch.sources.length > 0
          ? ch.sources
          : [
              {
                id: ch.id,
                playbackUrl: ch.playbackUrl,
                streamHint: ch.streamHint,
              },
            ],
    })),
  };
}

export async function resolveV1LiveStreamPayload(
  input: ResolveV1LiveStreamInput,
  deps: ResolveV1LiveStreamDeps = {},
): Promise<V1LiveStreamResponse> {
  const getChannelById =
    deps.getChannelById ?? ((id) => liveCatalogService.getChannelById(id));

  const channel = await getChannelById(input.channelId);
  if (!channel) {
    throw new V1ApiError(
      404,
      "NOT_FOUND",
      `Canal en vivo '${input.channelId}' no encontrado`,
    );
  }

  const isDynamicChannel =
    channel.isDynamic === true || channel.id.startsWith(DYNAMIC_SOURCE_PREFIX);
  let format: LiveStreamFormat | null;
  let resolvedDynamic: ResolvedSportsStream | null = null;

  if (isDynamicChannel) {
    if (input.mode === "native") {
      const resolveDynamicSource =
        deps.resolveDynamicSource ??
        ((id: string) => sportsLiveService.resolveSourceById(id));
      try {
        resolvedDynamic = await resolveDynamicSource(channel.id);
      } catch (err: unknown) {
        const details = err instanceof Error ? err.message : String(err);
        console.warn("[v1-live] Failed to pre-resolve dynamic live source:", details);
        resolvedDynamic = null;
      }
      if (!resolvedDynamic) {
        throw new V1ApiError(
          502,
          "STREAM_UNAVAILABLE",
          `La señal de '${channel.name}' no está disponible en este momento`,
        );
      }
      format = resolvedDynamic.format;
    } else {
      format = "hls";
    }
  } else {
    format = inferFormatFromUrl(channel.streamUrl);
    if (!format) {
      const probe = await probeChannel(
        {
          name: channel.name,
          url: channel.streamUrl,
          group: channel.group,
          headers: channel.headers,
          rawExtinfAttributes: {},
          rawVlcOpts: [],
        },
        {
          fetchFn: deps.fetchFn,
          timeoutMs: 6_000,
          verifySegment: false,
        },
      );

      if (!probe.alive || !probe.format) {
        throw new V1ApiError(
          502,
          "STREAM_UNAVAILABLE",
          `La señal de '${channel.name}' no está disponible en este momento`,
        );
      }
      format = probe.format;
    }
  }

  const nowMs = deps.nowMs ?? Date.now();
  const token = sealLiveToken(
    isDynamicChannel
      ? resolvedDynamic
        ? {
            url: resolvedDynamic.streamUrl,
            headers: resolvedDynamic.headers,
            dynamicSourceId: channel.id,
          }
        : { dynamicSourceId: channel.id }
      : { url: channel.streamUrl, headers: channel.headers },
    { secret: deps.tokenSecret, ttlMs: STREAM_TOKEN_TTL_MS, nowMs },
  );

  const rawParam = input.mode === "native" ? "&raw=1" : "";
  const relativeUrl = `${LIVE_STREAM_BASE_PATH}?t=${encodeURIComponent(token)}&kind=entry${rawParam}`;
  const baseOrigin = formatBaseOrigin(input.origin);
  const url = baseOrigin ? `${baseOrigin}${relativeUrl}` : relativeUrl;

  return {
    channelId: channel.id,
    number: channel.number,
    name: channel.name,
    group: channel.group,
    logo: channel.logo ?? FALLBACK_LOGO_PATH,
    format,
    mimeType:
      format === "mpegts" ? "video/mp2t" : "application/vnd.apple.mpegurl",
    url,
    relativeUrl,
    expiresAt: new Date(nowMs + STREAM_TOKEN_TTL_MS).toISOString(),
  };
}
