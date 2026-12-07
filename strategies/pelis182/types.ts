export interface Pelis182DetailContext {
  provider: "pelis182";
  slug: string;
  playerUrl?: string;
  playerUrls?: string[];
  mediaType?: "movie" | "serie";
  season?: number;
  episode?: number;
}

export interface Pelis182EpisodeTarget {
  season: number;
  episode: number;
  label: string;
  playerUrl: string;
}

export interface Pelis182PlayerTargets {
  episodes: Pelis182EpisodeTarget[];
  moviePlayerUrls: string[];
}

export interface ResolvedPelis182Stream {
  m3u8Url: string;
  hosterReferer: string;
}
