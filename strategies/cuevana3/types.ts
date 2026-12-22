export const CUEVANA3_PROVIDER_ID = "cuevana3";
export const CUEVANA3_PROVIDER_NAME = "Cuevana 3";
export const CUEVANA3_BASE_URL = "https://wv3.cuevana3.eu";
export const CUEVANA3_SLUG_PREFIX = "cv3--";

export interface Cuevana3Titles {
  name?: string;
  original?: { name?: string };
}

export interface Cuevana3Images {
  poster?: string;
  backdrop?: string;
}

export interface Cuevana3Genre {
  name?: string;
}

export interface Cuevana3SlugInfo {
  name?: string;
  season?: string;
  episode?: string;
}

export interface Cuevana3ListItem {
  TMDbId?: string | number;
  titles?: Cuevana3Titles;
  images?: Cuevana3Images;
  releaseDate?: string;
  url?: { slug?: string };
  slug?: Cuevana3SlugInfo;
  rate?: { average?: number | string };
}

export interface Cuevana3ListPageProps {
  movies?: Cuevana3ListItem[];
  pages?: number;
}

export interface Cuevana3VideoSource {
  cyberlocker?: string;
  result?: string;
  quality?: string;
}

export interface Cuevana3VideosByLang {
  latino?: Cuevana3VideoSource[];
  spanish?: Cuevana3VideoSource[];
  english?: Cuevana3VideoSource[];
}

export interface Cuevana3MovieDetail {
  titles?: Cuevana3Titles;
  images?: Cuevana3Images;
  overview?: string;
  releaseDate?: string;
  runtime?: number | string;
  rate?: { average?: number | string };
  genres?: Cuevana3Genre[];
  videos?: Cuevana3VideosByLang;
}

export interface Cuevana3EpisodeItem {
  title?: string;
  number?: number | string;
  image?: string;
  overview?: string;
  slug?: Cuevana3SlugInfo;
}

export interface Cuevana3SeasonItem {
  number?: number | string;
  episodes?: Cuevana3EpisodeItem[];
}

export interface Cuevana3SerieDetail {
  titles?: Cuevana3Titles;
  images?: Cuevana3Images;
  overview?: string;
  releaseDate?: string;
  rate?: { average?: number | string };
  genres?: Cuevana3Genre[];
  slug?: Cuevana3SlugInfo;
  seasons?: Cuevana3SeasonItem[];
}

export interface Cuevana3DetailPageProps {
  thisMovie?: Cuevana3MovieDetail;
  thisSerie?: Cuevana3SerieDetail;
  episode?: { videos?: Cuevana3VideosByLang };
}
