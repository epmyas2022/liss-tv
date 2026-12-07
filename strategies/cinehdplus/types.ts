export interface CineHdPlusDetailContext {
  provider: "cinehdplus";
  slug: string;
  upstreamPath?: string;
  imdbId?: string;
  embedUrl?: string;
  mediaType?: "movie" | "serie";
  season?: number;
  episode?: number;
}

export interface PlayLatinSource {
  id?: string;
  name?: string;
  url: string;
  version?: string;
  embed?: boolean;
  kind?: string;
  rank?: number;
}

export interface PlayLatinEpisodeEntry {
  episode_number: number;
  title?: string;
  description?: string;
  sources?: PlayLatinSource[];
}

export interface PlayLatinSeasonEntry {
  season_number: number;
  episodes?: PlayLatinEpisodeEntry[];
}

export interface PlayLatinEmbedResponse {
  ok: boolean;
  sources?: PlayLatinSource[];
  tv?: {
    seasons?: PlayLatinSeasonEntry[];
  };
}

export interface ResolvedHlsStream {
  m3u8Url: string;
  hosterReferer: string;
}

export type UnlimplayMap = Record<string, Record<string, string>>;
