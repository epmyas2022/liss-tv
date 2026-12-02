import type { Episode, MediaItem, Season, StoredMovie } from "@/types/movie";
import { LAMOVIE_BASE_URL, LAMOVIE_UPLOADS_BASE_URL } from "./client";
import type { LaMovieEpisode, LaMoviePost, LaMoviePostType } from "./types";

const MAX_TAGS = 4;
const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/w500";
const SITE_BRAND_TITLE_RE = /^lamovie(?:\s*[-|:]|$)/i;

export const CATALOG_POST_TYPES: readonly LaMoviePostType[] = [
  "movies",
  "tvshows",
  "animes",
  "novels",
];

export function isCatalogPostType(type: string): type is LaMoviePostType {
  return (CATALOG_POST_TYPES as readonly string[]).includes(type);
}

export function resolveLaMovieImage(raw?: string | null): string {
  const trimmed = raw?.trim() || "";
  if (!trimmed) return "";
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/wp-content/")) return `${LAMOVIE_BASE_URL}${trimmed}`;
  if (
    trimmed.startsWith("/thumbs/") ||
    trimmed.startsWith("/backdrops/") ||
    trimmed.startsWith("/logos/")
  ) {
    return `${LAMOVIE_UPLOADS_BASE_URL}${trimmed}`;
  }
  if (trimmed.startsWith("/")) {
    return `${TMDB_IMAGE_BASE}${trimmed}`;
  }
  return `${LAMOVIE_UPLOADS_BASE_URL}/${trimmed}`;
}

function extractYear(post: LaMoviePost): string {
  const fromDate = post.release_date?.match(/^(\d{4})/)?.[1];
  if (fromDate) return fromDate;

  const fromTitle = post.title?.match(/\((\d{4})\)\s*$/)?.[1];
  return fromTitle || "";
}

function normalizeTitle(rawTitle: string): string {
  return rawTitle.replace(/\s*\(\d{4}\)\s*$/, "").trim();
}

function normalizeRating(post: LaMoviePost): string {
  const raw = post.rating ?? post.imdb_rating;
  if (raw === null || raw === undefined) return "";
  return String(raw).replace(/[^0-9.]/g, "").trim();
}

function formatDuration(rawRuntime?: string | number | null): string | undefined {
  if (rawRuntime === null || rawRuntime === undefined) return undefined;
  const parsed = Number(rawRuntime);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return `${Math.round(parsed)} min`;
}

export function mapPostToMediaItem(post: LaMoviePost): MediaItem | undefined {
  if (!post || !post.slug || !post.title || !isCatalogPostType(post.type)) {
    return undefined;
  }

  const title = normalizeTitle(post.title);
  if (!title || SITE_BRAND_TITLE_RE.test(title)) {
    return undefined;
  }

  const isMovie = post.type === "movies";
  const image =
    resolveLaMovieImage(post.images?.poster) ||
    resolveLaMovieImage(post.images?.backdrop);

  return {
    id: post.slug,
    link: isMovie ? `/pelicula/${post.slug}` : `/serie/${post.slug}`,
    title,
    image,
    year: extractYear(post),
    rating: normalizeRating(post),
    type: isMovie ? "movie" : "serie",
    provider: "lamovie",
    context: isMovie
      ? {
          provider: "lamovie",
          postId: post._id,
          slug: post.slug,
          postType: "movies",
        }
      : {
          provider: "lamovie",
          showPostId: post._id,
          slug: post.slug,
          postType: post.type,
        },
  };
}

export interface ShowEpisodeContext {
  id: number;
  slug: string;
  postType: LaMoviePostType;
  poster: string;
}

export function mapEpisodeToDomain(
  ep: LaMovieEpisode,
  show: ShowEpisodeContext,
): Episode {
  const image = ep.still_path
    ? resolveLaMovieImage(ep.still_path)
    : show.poster;

  return {
    numberEpisode: String(ep.episode_number),
    title: ep.title?.trim() || `Episodio ${ep.episode_number}`,
    caption: ep.overview?.trim() || "",
    image,
    link: `/serie/${show.slug}#s${ep.season_number}-e${ep.episode_number}`,
    context: {
      provider: "lamovie",
      episodePostId: ep._id,
      showPostId: show.id,
      slug: show.slug,
      postType: show.postType,
      season: ep.season_number,
      episode: ep.episode_number,
    },
  };
}

export function mapPostToMediaDetail(
  post: LaMoviePost,
  genreMap: Map<number, string>,
  seasons?: Season[],
): Omit<StoredMovie, "link" | "updatedAt"> | undefined {
  if (!post || !post.slug || !post.title || !isCatalogPostType(post.type)) {
    return undefined;
  }

  const title = normalizeTitle(post.title);
  if (!title || SITE_BRAND_TITLE_RE.test(title)) {
    return undefined;
  }

  const isMovie = post.type === "movies";
  const poster = resolveLaMovieImage(post.images?.poster);
  const backdrop = resolveLaMovieImage(post.images?.backdrop);
  const image = poster || backdrop;
  const backgroundImage = backdrop || image;

  const tags: string[] = [];
  if (Array.isArray(post.genres)) {
    for (const genreId of post.genres) {
      const name = genreMap.get(genreId);
      if (name && !tags.includes(name)) {
        tags.push(name);
      }
      if (tags.length >= MAX_TAGS) break;
    }
  }

  return {
    title,
    image,
    backgroundImage,
    year: extractYear(post),
    rating: normalizeRating(post),
    duration: formatDuration(post.runtime),
    caption: post.overview?.trim() || undefined,
    tags: tags.length > 0 ? tags : undefined,
    type: isMovie ? "movie" : "serie",
    provider: "lamovie",
    movieUrl: undefined,
    episodes: seasons && seasons.length > 0 ? seasons : undefined,
    context: isMovie
      ? {
          provider: "lamovie",
          postId: post._id,
          slug: post.slug,
          postType: "movies",
        }
      : {
          provider: "lamovie",
          showPostId: post._id,
          slug: post.slug,
          postType: post.type,
        },
  };
}
