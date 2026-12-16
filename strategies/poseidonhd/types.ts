export const POSEIDONHD_PROVIDER_ID = "poseidonhd";
export const POSEIDONHD_PROVIDER_NAME = "PoseidonHD";
export const POSEIDONHD_BASE_URL = "https://www.poseidonhd2.co";

export interface PoseidonTitleBlock {
  name?: string;
  original?: {
    name?: string;
  };
}

export interface PoseidonImagesBlock {
  poster?: string;
  backdrop?: string;
}

export interface PoseidonRateBlock {
  average?: number | string;
}

export interface PoseidonUrlBlock {
  slug?: string;
}

export interface PoseidonGenreItem {
  name?: string;
  slug?: string;
}

export interface PoseidonListItem {
  TMDbId?: string | number;
  titles?: PoseidonTitleBlock;
  images?: PoseidonImagesBlock;
  overview?: string;
  runtime?: number | string;
  releaseDate?: string;
  url?: PoseidonUrlBlock;
  rate?: PoseidonRateBlock;
  genres?: PoseidonGenreItem[];
}

export interface PoseidonVideoSource {
  cyberlocker?: string;
  result?: string;
  quality?: string;
}

export interface PoseidonVideosByLang {
  latino?: PoseidonVideoSource[];
  spanish?: PoseidonVideoSource[];
  english?: PoseidonVideoSource[];
}

export interface PoseidonMovieDetail extends PoseidonListItem {
  videos?: PoseidonVideosByLang;
}

export interface PoseidonEpisodeItem {
  number?: number | string;
  title?: string;
  overview?: string;
  image?: string;
  releaseDate?: string;
  url?: PoseidonUrlBlock;
}

export interface PoseidonSeasonItem {
  number?: number | string;
  episodes?: PoseidonEpisodeItem[];
}

export interface PoseidonSerieDetail extends PoseidonListItem {
  seasons?: PoseidonSeasonItem[];
}

export interface PoseidonEpisodePageDetail {
  number?: number | string;
  title?: string;
  videos?: PoseidonVideosByLang;
}

export interface PoseidonListPageProps {
  movies?: PoseidonListItem[];
  pages?: number;
}

export interface PoseidonDetailPageProps {
  thisMovie?: PoseidonMovieDetail;
  thisSerie?: PoseidonSerieDetail;
  episode?: PoseidonEpisodePageDetail;
}
