import type { DriverQuery, GetUrlOptions, MovieDriver, Movies, StoredMovie, Url } from "@/types/movie";
import { get, getAllData, upsert, upsertAll } from "@/services/movie.store";
import { resolveCachedStream } from "@/services/stream-cache.service";

const INVALID_CACHED_TITLE_PATTERN = /^sinopsis$/i;

export class CachedDriverDecorator implements MovieDriver {
  private readonly innerDriver: MovieDriver;

  constructor(innerDriver: MovieDriver) {
    this.innerDriver = innerDriver;
  }

  get id(): string {
    return this.innerDriver.id;
  }

  get name(): string {
    return this.innerDriver.name;
  }

  private isPastHours(dateString: string, hours: number): boolean {
    return (Date.now() - new Date(dateString).getTime()) / (1000 * 60 * 60) > hours;
  }

  private isPastDays(dateString: string, days: number): boolean {
    return (Date.now() - new Date(dateString).getTime()) / (1000 * 60 * 60 * 24) > days;
  }

  private buildCacheKey(query?: DriverQuery): string {
    const page = query?.pageNumber ?? 1;
    if (query?.search) {
      return `${this.id}:search:${query.search.toLowerCase().trim()}:page:${page}`;
    }
    if (!query?.slug || query.slug === "") {
      return `${this.id}:home:page:${page}`;
    }
    return `${this.id}:${query.slug}:page:${page}`;
  }

  async getAll(query?: DriverQuery): Promise<Movies | undefined> {
    const key = this.buildCacheKey(query);
    const cached = getAllData<Movies>(this.id, key);
    const maxAgeHours = query?.search ? 1 : 8;

    if (cached && !this.isPastHours(cached.updatedAt, maxAgeHours)) {
      return cached.data;
    }

    const fresh = await this.innerDriver.getAll(query);
    if (fresh) {
      // Ensure all items are stamped with provider id
      const stampedMovies = fresh.movies.map((m) => ({
        ...m,
        provider: m.provider || this.id,
      }));
      const stampedResult: Movies = {
        ...fresh,
        movies: stampedMovies,
      };
      upsertAll<Movies>(this.id, key, stampedResult);
      return stampedResult;
    }

    return fresh;
  }

  async getDetail(link: string): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const cached = get(this.id, link);
    const isSerie = link.includes("serie");

    const normalizedCachedTitle = cached?.title?.trim() ?? "";
    const hasValidCachedTitle =
      Boolean(normalizedCachedTitle) &&
      normalizedCachedTitle.toLowerCase() !== this.name.toLowerCase() &&
      !INVALID_CACHED_TITLE_PATTERN.test(normalizedCachedTitle);
    const hasExcessiveCachedTags = (cached?.tags?.length ?? 0) > 10;

    if (
      hasValidCachedTitle &&
      !hasExcessiveCachedTags &&
      cached?.image &&
      cached?.backgroundImage &&
      !this.isPastDays(cached.updatedAt, 7) &&
      (!isSerie || cached?.episodes?.length)
    ) {
      return {
        ...cached,
        provider: cached.provider || this.id,
        episodes: cached.episodes?.map((season) => ({
          ...season,
          episodes: season.episodes?.map((ep) => ({
            ...ep,
            context: {
              ...ep.context,
              provider: (ep.context?.provider as string | undefined) || this.id,
            },
          })),
        })),
      };
    }

    const fresh = await this.innerDriver.getDetail(link);
    if (fresh) {
      if (!fresh.title || fresh.title.trim() === "") {
        return fresh;
      }

      const stamped = {
        ...fresh,
        provider: this.id,
        episodes: fresh.episodes?.map((season) => ({
          ...season,
          episodes: season.episodes?.map((ep) => ({
            ...ep,
            context: {
              ...ep.context,
              provider: (ep.context?.provider as string | undefined) || this.id,
            },
          })),
        })),
      };
      upsert(this.id, link, stamped);
      return stamped;
    }

    return fresh;
  }

  private buildStreamCachePath(path: string, options?: GetUrlOptions): string {
    if (/#s\d+-e\d+\b/i.test(path)) {
      return path;
    }
    const rawSeason = options?.season ?? options?.detailContext?.season ?? options?.params?.season;
    const rawEpisode = options?.episode ?? options?.detailContext?.episode ?? options?.params?.episode;
    const season = Number(rawSeason);
    const episode = Number(rawEpisode);
    if (
      Number.isInteger(season) &&
      season > 0 &&
      Number.isInteger(episode) &&
      episode > 0
    ) {
      return `${path}#s${season}-e${episode}`;
    }
    return path;
  }

  async getUrl(path: string, options?: GetUrlOptions): Promise<Url> {
    const cachePath = this.buildStreamCachePath(path, options);
    const cached = await resolveCachedStream(cachePath, this.id);
    if (cached) {
      return cached;
    }
    return await this.innerDriver.getUrl(path, options);
  }
}
