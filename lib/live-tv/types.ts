export interface LiveStreamHeaders {
  userAgent?: string;
  referer?: string;
  origin?: string;
}

export interface RawM3uEntry {
  name: string;
  url: string;
  group: string;
  logo?: string;
  tvgId?: string;
  tvgName?: string;
  headers: LiveStreamHeaders;
  rawExtinfAttributes: Record<string, string>;
  rawVlcOpts: string[];
}

export interface PlaylistConfigEntry {
  id: string;
  name: string;
  source: string;
}

export interface LiveChannel {
  id: string;
  number: number;
  name: string;
  group: string;
  logo: string | null;
  tvgId?: string;
  playlistId: string;
  playlistName: string;
  streamUrl: string;
  headers: LiveStreamHeaders;
  isDynamic?: boolean;
}

export type LiveStreamFormat = "hls" | "mpegts";
export type LiveStreamHint = LiveStreamFormat | "auto";

export interface PublicLiveChannelSource {
  id: string;
  playbackUrl: string;
  streamHint: LiveStreamHint;
  label?: string;
  isDynamic?: boolean;
}

export interface PublicLiveChannel {
  id: string;
  number: number;
  name: string;
  group: string;
  logo: string | null;
  playbackUrl: string;
  streamHint: LiveStreamHint;
  sources: PublicLiveChannelSource[];
  startsAt?: string;
  isDynamic?: boolean;
}

export interface LiveCatalogResult {
  channels: PublicLiveChannel[];
  partialErrors: string[];
}

export type ChannelProbeStatus =
  | "alive"
  | "http_error"
  | "timeout"
  | "too_slow"
  | "network_error"
  | "not_hls"
  | "empty_playlist"
  | "dead_variant"
  | "dead_segment";

export interface ChannelProbeResult {
  entry: RawM3uEntry;
  alive: boolean;
  status: ChannelProbeStatus;
  format?: LiveStreamFormat;
  httpStatus?: number;
  durationMs: number;
  reason?: string;
  resolutionHeight?: number;
  bandwidth?: number;
  throughputKbps?: number;
  segmentDownloadMs?: number;
}

export type LivePlaylistErrorCode =
  | "CONFIG_ERROR"
  | "LOAD_ERROR"
  | "PARSE_ERROR"
  | "NOT_FOUND"
  | "UPSTREAM_ERROR";

export class LivePlaylistError extends Error {
  public readonly code: LivePlaylistErrorCode;

  constructor(code: LivePlaylistErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LivePlaylistError";
    this.code = code;
  }
}
