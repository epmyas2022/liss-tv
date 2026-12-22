import type { Episode, Season, StoredMovie, StrategyGetMovieDetails } from "@/types/movie";
import { Cuevana3Error, cuevana3Fetch, extractCuevana3NextData } from "./client";
import {
  extractCuevana3Year,
  formatCuevana3Rating,
  normalizeCuevana3PosterUrl,
} from "./get-all.operation";
import {
  CUEVANA3_BASE_URL,
  CUEVANA3_PROVIDER_ID,
  CUEVANA3_SLUG_PREFIX,
  type Cuevana3DetailPageProps,
  type Cuevana3Genre,
  type Cuevana3MovieDetail,
  type Cuevana3SeasonItem,
  type Cuevana3SerieDetail,
} from "./types";

const ENCODED_LINK_PATTERN = new RegExp(`^(pelicula|serie)/${CUEVANA3_SLUG_PREFIX}([^/?#]+)`, "i");
const UPSTREAM_ROUTE_BY_KIND: Record<string, string> = {
  pelicula: "ver-pelicula",
  serie: "ver-serie",
};

type DetailResult = Omit<StoredMovie, "link" | "updatedAt">;

export interface Cuevana3GetDetailDeps {
  fetchFn?: typeof fetch;
}

function cleanLinkPath(rawLink: string): string {
  return rawLink.trim().split("#")[0].split("?")[0].replace(/^\/+|\/+$/g, "").replace(/\/player$/i, "");
}

export function parseCuevana3Link(rawLink: string): { kind: "pelicula" | "serie"; slug: string } | null {
  const match = cleanLinkPath(rawLink).match(ENCODED_LINK_PATTERN);
  if (!match) return null;
  return { kind: match[1].toLowerCase() as "pelicula" | "serie", slug: match[2] };
}

export function buildCuevana3EpisodeSlug(serieSlug: string, season: number, episode: number): string {
  return `${serieSlug}-temporada-${season}-episodio-${episode}`;
}

export function toCuevana3UpstreamUrl(rawLink: string): string {
  const withoutHash = rawLink.trim().split("#")[0];
  if (/^https?:\/\//i.test(withoutHash)) return withoutHash;

  const parsed = parseCuevana3Link(rawLink);
  if (parsed) {
    return `${CUEVANA3_BASE_URL}/${UPSTREAM_ROUTE_BY_KIND[parsed.kind]}/${parsed.slug}`;
  }
  return `${CUEVANA3_BASE_URL}/${cleanLinkPath(rawLink)}`;
}

function formatDuration(runtime?: number | string): string {
  const mins = Number(runtime);
  if (runtime === undefined || runtime === "" || !Number.isFinite(mins) || mins <= 0) return "";
  return `${Math.round(mins)} min`;
}

function mapGenres(genres?: Cuevana3Genre[]): string[] {
  return (genres ?? [])
    .map((g) => g.name?.trim())
    .filter((name): name is string => Boolean(name));
}

function mapMovieDetail(movie: Cuevana3MovieDetail): DetailResult {
  return {
    title: movie.titles?.name?.trim() || movie.titles?.original?.name?.trim() || "",
    image: normalizeCuevana3PosterUrl(movie.images?.poster),
    backgroundImage: movie.images?.backdrop?.trim() ?? "",
    caption: movie.overview?.trim() ?? "",
    year: extractCuevana3Year(movie.releaseDate),
    duration: formatDuration(movie.runtime),
    rating: formatCuevana3Rating(movie.rate?.average),
    tags: mapGenres(movie.genres),
    type: "movie",
    provider: CUEVANA3_PROVIDER_ID,
  };
}

function mapSeason(rawSeason: Cuevana3SeasonItem, serieSlug: string, poster: string): Season | null {
  const seasonNum = Number(rawSeason.number);
  if (!Number.isFinite(seasonNum) || seasonNum <= 0) return null;

  const episodes: Episode[] = [];
  for (const rawEp of rawSeason.episodes ?? []) {
    const epNum = Number(rawEp.number);
    if (!Number.isFinite(epNum) || epNum <= 0) continue;
    episodes.push({
      link: `/serie/${CUEVANA3_SLUG_PREFIX}${serieSlug}#s${seasonNum}-e${epNum}`,
      title: rawEp.title?.trim() || `Episodio ${epNum}`,
      image: rawEp.image?.trim() || poster,
      numberEpisode: String(epNum),
      caption: rawEp.overview?.trim() ?? "",
      context: {
        provider: CUEVANA3_PROVIDER_ID,
        season: seasonNum,
        episode: epNum,
        episodeSlug: buildCuevana3EpisodeSlug(serieSlug, seasonNum, epNum),
      },
    });
  }

  return episodes.length > 0 ? { season: String(seasonNum), episodes } : null;
}

function mapSerieDetail(serie: Cuevana3SerieDetail, fallbackSlug: string): DetailResult {
  const poster = normalizeCuevana3PosterUrl(serie.images?.poster);
  const serieSlug = serie.slug?.name?.trim() || fallbackSlug;
  const seasons = (serie.seasons ?? [])
    .map((season) => mapSeason(season, serieSlug, poster))
    .filter((season): season is Season => season !== null);

  return {
    title: serie.titles?.name?.trim() || serie.titles?.original?.name?.trim() || "",
    image: poster,
    backgroundImage: serie.images?.backdrop?.trim() ?? "",
    caption: serie.overview?.trim() ?? "",
    year: extractCuevana3Year(serie.releaseDate),
    rating: formatCuevana3Rating(serie.rate?.average),
    tags: mapGenres(serie.genres),
    type: "serie",
    provider: CUEVANA3_PROVIDER_ID,
    episodes: seasons,
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: Cuevana3GetDetailDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  private async fetchDetailHtml(upstreamUrl: string): Promise<string | null> {
    try {
      return await cuevana3Fetch(upstreamUrl, { fetchFn: this.fetchFn });
    } catch (error: unknown) {
      if (error instanceof Cuevana3Error && error.statusCode === 404) return null;
      throw error;
    }
  }

  async operation(link: string): Promise<DetailResult | undefined> {
    const html = await this.fetchDetailHtml(toCuevana3UpstreamUrl(link));
    if (!html) return undefined;

    const props = extractCuevana3NextData<Cuevana3DetailPageProps>(html);
    if (props?.thisMovie) return mapMovieDetail(props.thisMovie);
    if (props?.thisSerie) {
      return mapSerieDetail(props.thisSerie, parseCuevana3Link(link)?.slug ?? "");
    }
    return undefined;
  }
}
