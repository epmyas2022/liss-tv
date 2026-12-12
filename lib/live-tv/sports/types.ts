import type { LiveStreamFormat, LiveStreamHeaders } from "@/lib/live-tv/types";

export interface SportsSourceRef {
  id: string;
  providerId: string;
  label: string;
  targetUrl: string;
  channelHint?: string;
}

export interface LiveSportsEvent {
  id: string;
  providerId: string;
  title: string;
  league?: string;
  startsAt?: string;
  isLive: boolean;
  logo?: string | null;
  sources: SportsSourceRef[];
}

export interface ResolvedSportsStream {
  streamUrl: string;
  headers: LiveStreamHeaders;
  format: LiveStreamFormat;
  expiresAt: number;
}

export interface SportsEventProvider {
  readonly id: string;
  readonly name: string;
  getEvents(signal?: AbortSignal): Promise<LiveSportsEvent[]>;
  resolveStream(
    source: SportsSourceRef,
    signal?: AbortSignal,
  ): Promise<ResolvedSportsStream>;
}

export class SportsProviderError extends Error {
  public readonly providerId: string;
  public readonly code: string;

  constructor(
    providerId: string,
    code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SportsProviderError";
    this.providerId = providerId;
    this.code = code;
  }
}

export class SportsStreamNotFoundError extends SportsProviderError {
  constructor(providerId: string, message: string, options?: ErrorOptions) {
    super(providerId, "STREAM_NOT_FOUND", message, options);
    this.name = "SportsStreamNotFoundError";
  }
}

export class SportsDrmUnsupportedError extends SportsProviderError {
  constructor(providerId: string, message: string, options?: ErrorOptions) {
    super(providerId, "DRM_UNSUPPORTED", message, options);
    this.name = "SportsDrmUnsupportedError";
  }
}
