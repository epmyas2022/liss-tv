export type PelismartUpstreamType = "pelicula" | "serie" | "anime";

export interface PelismartDetailContext {
  provider: "pelismart";
  slug: string;
  vidurl?: string;
  upstreamType?: PelismartUpstreamType;
  season?: number;
  episode?: number;
}

export interface PelismartEpisodeApiResponse {
  success?: boolean;
  html?: string;
  title?: string;
  episodeTitle?: string;
  serieTitle?: string;
  type?: string;
  slug?: string;
  temporada?: number | string;
  episodio?: number | string;
  previous?: string | null;
  next?: string | null;
  totalEpisodes?: number;
}
