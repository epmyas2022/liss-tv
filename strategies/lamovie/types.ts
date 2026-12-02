export type LaMoviePostType = "movies" | "tvshows" | "animes" | "novels";

export interface LaMovieImages {
  poster?: string | null;
  backdrop?: string | null;
  logo?: string | null;
}

export interface LaMoviePost {
  _id: number;
  title: string;
  overview?: string | null;
  slug: string;
  images?: LaMovieImages | null;
  rating?: string | number | null;
  imdb_rating?: string | number | null;
  genres?: number[];
  type: string;
  release_date?: string | null;
  runtime?: string | number | null;
}

export interface LaMoviePagination {
  current_page: number;
  last_page: number;
  per_page?: number;
  total?: number;
}

export interface LaMovieListingResponse {
  error: boolean;
  message?: string;
  data?: {
    posts?: LaMoviePost[];
    pagination?: LaMoviePagination;
  };
}

export interface LaMovieSingleResponse {
  error: boolean;
  message?: string;
  data?: LaMoviePost;
}

export interface LaMovieEpisode {
  _id: number;
  title: string;
  slug: string;
  overview?: string | null;
  still_path?: string | null;
  season_number: number;
  episode_number: number;
}

export interface LaMovieEpisodesListResponse {
  error: boolean;
  message?: string;
  data?: {
    posts?: LaMovieEpisode[];
    seasons?: Array<string | number>;
    pagination?: LaMoviePagination;
  };
}

export interface LaMovieEmbed {
  language?: string | null;
  legacyLanguageLabel?: string | null;
  lang?: string | null;
  server?: string | null;
  provider?: string | null;
  quality?: string | null;
  url?: string | null;
}

export interface LaMoviePlayerResponse {
  error: boolean;
  message?: string;
  data?: {
    embeds?: LaMovieEmbed[];
    downloads?: unknown[];
  };
}

export interface LaMovieWpGenre {
  id: number;
  name: string;
}

export interface LaMovieDetailContext {
  provider: "lamovie";
  slug: string;
  postType: LaMoviePostType;
  postId?: number;
  showPostId?: number;
  episodePostId?: number;
  season?: number;
  episode?: number;
}
