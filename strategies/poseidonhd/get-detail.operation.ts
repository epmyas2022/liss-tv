import type {
  Episode,
  Season,
  StoredMovie,
  StrategyGetMovieDetails,
} from "@/types/movie";
import {
  extractNextDataProps,
  PoseidonHdError,
  poseidonHdFetch,
} from "@/strategies/poseidonhd/client";
import {
  POSEIDONHD_BASE_URL,
  POSEIDONHD_PROVIDER_ID,
  type PoseidonDetailPageProps,
  type PoseidonMovieDetail,
  type PoseidonSerieDetail,
} from "@/strategies/poseidonhd/types";

export interface PoseidonHdGetDetailDeps {
  fetchFn?: typeof fetch;
}

const ENCODED_POSEIDON_SLUG_PATTERN =
  /^(pelicula|serie)\/ph-(\d+)--([^/?#]+)(?:\/.*)?$/i;

export function toPoseidonUpstreamUrl(rawLink: string): string {
  const trimmed = rawLink.trim();
  const withoutHash = trimmed.split("#")[0].split("?")[0];
  if (/^https?:\/\//i.test(withoutHash)) {
    return withoutHash;
  }
  const clean = withoutHash.replace(/^\/+|\/+$/g, "");
  const encodedMatch = clean.match(ENCODED_POSEIDON_SLUG_PATTERN);
  if (encodedMatch) {
    const kind = encodedMatch[1].toLowerCase();
    const tmdbId = encodedMatch[2];
    const slug = encodedMatch[3];
    return `${POSEIDONHD_BASE_URL}/${kind}/${tmdbId}/${slug}`;
  }
  if (clean.startsWith("series/")) {
    return `${POSEIDONHD_BASE_URL}/serie/${clean.slice("series/".length)}`;
  }
  if (clean.startsWith("movies/")) {
    return `${POSEIDONHD_BASE_URL}/pelicula/${clean.slice("movies/".length)}`;
  }
  return `${POSEIDONHD_BASE_URL}/${clean}`;
}

function toInternalSerieLink(rawLink: string, serie: PoseidonSerieDetail): string {
  const withoutHash = rawLink.trim().split("#")[0].split("?")[0];
  const clean = withoutHash.replace(/^\/+|\/+$/g, "");
  if (ENCODED_POSEIDON_SLUG_PATTERN.test(clean)) {
    return `/${clean}`;
  }
  const rawSlug = serie.url?.slug?.trim().replace(/^series\//i, "").replace(/^serie\//i, "");
  if (rawSlug) {
    const parts = rawSlug.split("/").filter(Boolean);
    if (parts.length >= 2) {
      return `/serie/ph-${parts[0]}--${parts.slice(1).join("-")}`;
    }
  }
  const urlMatch = clean.match(/serie\/(\d+)\/([^/]+)/i);
  if (urlMatch) {
    return `/serie/ph-${urlMatch[1]}--${urlMatch[2]}`;
  }
  return `/${clean}`;
}

function extractYear(releaseDate?: string): string {
  if (!releaseDate) return "";
  const match = releaseDate.match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : "";
}

function formatDuration(runtime?: number | string): string {
  if (runtime === undefined || runtime === null || runtime === "") return "";
  const mins = Number(runtime);
  if (!Number.isFinite(mins) || mins <= 0) return String(runtime);
  return `${Math.round(mins)} min`;
}

function formatRating(average?: number | string): string {
  if (average === undefined || average === null || average === "") return "";
  const num = Number(average);
  if (!Number.isFinite(num) || num <= 0) return "";
  return num.toFixed(1);
}

function mapMovieDetail(
  movie: PoseidonMovieDetail,
): Omit<StoredMovie, "link" | "updatedAt"> {
  const title = movie.titles?.name?.trim() || movie.titles?.original?.name?.trim() || "";
  const tags = (movie.genres ?? [])
    .map((g) => g.name?.trim())
    .filter((name): name is string => Boolean(name));

  return {
    title,
    image: movie.images?.poster?.trim() ?? "",
    backgroundImage: movie.images?.backdrop?.trim() ?? "",
    caption: movie.overview?.trim() ?? "",
    year: extractYear(movie.releaseDate),
    duration: formatDuration(movie.runtime),
    rating: formatRating(movie.rate?.average),
    tags,
    type: "movie",
    provider: POSEIDONHD_PROVIDER_ID,
  };
}

function mapSerieDetail(
  serie: PoseidonSerieDetail,
  internalSerieLink: string,
): Omit<StoredMovie, "link" | "updatedAt"> {
  const title = serie.titles?.name?.trim() || serie.titles?.original?.name?.trim() || "";
  const poster = serie.images?.poster?.trim() ?? "";
  const tags = (serie.genres ?? [])
    .map((g) => g.name?.trim())
    .filter((name): name is string => Boolean(name));

  const seasons: Season[] = [];
  const baseLinkClean = internalSerieLink.replace(/\/+$/, "");

  for (const rawSeason of serie.seasons ?? []) {
    const seasonNum = Number(rawSeason.number);
    if (!Number.isFinite(seasonNum) || seasonNum <= 0) continue;

    const episodes: Episode[] = [];
    for (const rawEp of rawSeason.episodes ?? []) {
      const epNum = Number(rawEp.number);
      if (!Number.isFinite(epNum) || epNum <= 0) continue;
      const epLink = `${baseLinkClean}#s${seasonNum}-e${epNum}`;
      episodes.push({
        link: epLink,
        title: rawEp.title?.trim() || `Episodio ${epNum}`,
        image: rawEp.image?.trim() || poster,
        numberEpisode: String(epNum),
        caption: rawEp.overview?.trim() ?? "",
        context: {
          provider: POSEIDONHD_PROVIDER_ID,
          season: seasonNum,
          episode: epNum,
        },
      });
    }

    if (episodes.length > 0) {
      seasons.push({
        season: String(seasonNum),
        episodes,
      });
    }
  }

  return {
    title,
    image: poster,
    backgroundImage: serie.images?.backdrop?.trim() ?? "",
    caption: serie.overview?.trim() ?? "",
    year: extractYear(serie.releaseDate),
    duration: formatDuration(serie.runtime),
    rating: formatRating(serie.rate?.average),
    tags,
    type: "serie",
    provider: POSEIDONHD_PROVIDER_ID,
    episodes: seasons,
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: PoseidonHdGetDetailDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(
    link: string,
  ): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const upstreamUrl = toPoseidonUpstreamUrl(link);
    let html: string;
    try {
      html = await poseidonHdFetch(upstreamUrl, { fetchFn: this.fetchFn });
    } catch (error: unknown) {
      if (error instanceof PoseidonHdError && error.statusCode === 404) {
        return undefined;
      }
      throw error;
    }
    const props = extractNextDataProps<PoseidonDetailPageProps>(html);
    if (!props) return undefined;

    if (props.thisMovie) {
      return mapMovieDetail(props.thisMovie);
    }

    if (props.thisSerie) {
      return mapSerieDetail(props.thisSerie, toInternalSerieLink(link, props.thisSerie));
    }

    return undefined;
  }
}
