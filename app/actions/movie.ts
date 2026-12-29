"use server";

import { cookies } from "next/headers";
import { withTimeout, attempts, inferProviderFromLink } from "@/utils/utils";
import { DriverRegistry } from "@/drivers/registry";
import {
  AlternateEpisodeNotFoundError,
  findAlternateProviders,
  resolveAlternateStream,
  type FindAlternateProvidersInput,
  type FindAlternateProvidersResult,
  type ResolveAlternateStreamInput,
} from "@/services/cross-provider.service";
import {
  getTmdbCatalog,
  getTmdbDetail,
  isTmdbConfigured,
  parseTmdbLink,
} from "@/services/tmdb.service";
import {
  resolveTmdbSources,
  resolveTmdbStream,
} from "@/services/tmdb-source-resolver.service";
import type { GetUrlOptions, MovieDriver, Url } from "@/types/movie";
import { get, getAny, findProviderBySlugOrLink } from "@/services/movie.store";

const PROVIDER_COOKIE_NAME = "liss_provider";
const DEFAULT_PROVIDER = "poseidonhd";
const STREAM_RESOLVE_TIMEOUT_MS = 25_000;
const STREAM_RESOLVE_ATTEMPTS = 1;

export async function getActiveProviderId(): Promise<string> {
  try {
    const cookieStore = await cookies();
    const provider = cookieStore.get(PROVIDER_COOKIE_NAME)?.value;
    return provider || DEFAULT_PROVIDER;
  } catch {
    return DEFAULT_PROVIDER;
  }
}

export async function setActiveProvider(providerId: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(PROVIDER_COOKIE_NAME, providerId, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365, // 1 year
    sameSite: "lax",
    httpOnly: true,
  });
}

export async function getAvailableProviders(): Promise<{ id: string; name: string }[]> {
  return DriverRegistry.getAvailableProviders();
}

async function getActiveDriver(explicitProviderId?: string): Promise<MovieDriver> {
  const providerId = explicitProviderId || (await getActiveProviderId());
  return DriverRegistry.resolveDriverForContent(providerId);
}

export async function getAllMovies(
  search?: string,
  filter?: string,
  page?: number,
) {
  if (isTmdbConfigured()) {
    return await getTmdbCatalog({ search, filter, page });
  }
  const driver = await getActiveDriver();
  return await driver.getAll({ search, slug: filter, pageNumber: page });
}

export async function getDetails(link: string, providerId?: string) {
  const tmdbTarget = parseTmdbLink(link);
  if (tmdbTarget && isTmdbConfigured()) {
    return await getTmdbDetail(tmdbTarget.type, tmdbTarget.tmdbId);
  }

  const activeCookieProvider = await getActiveProviderId();
  const resolvedProvider =
    providerId ||
    activeCookieProvider ||
    inferProviderFromLink(link) ||
    findProviderBySlugOrLink(link) ||
    DEFAULT_PROVIDER;

  const driver = await getActiveDriver(resolvedProvider);
  return await driver.getDetail(link);
}

export async function getMovieUrl(
  link: string,
  options?: GetUrlOptions
): Promise<Url | { error: string }> {
  try {
    const tmdbTarget = parseTmdbLink(link);
    if (tmdbTarget && isTmdbConfigured()) {
      const hashMatch = link.match(/#s(\d+)-e(\d+)/i);
      const seasonRaw =
        options?.season ??
        options?.detailContext?.season ??
        options?.params?.season ??
        hashMatch?.[1];
      const episodeRaw =
        options?.episode ??
        options?.detailContext?.episode ??
        options?.params?.episode ??
        hashMatch?.[2];
      const season = seasonRaw !== undefined ? Number(seasonRaw) : undefined;
      const episode = episodeRaw !== undefined ? Number(episodeRaw) : undefined;
      const preferredProvider =
        (options?.params?.preferredProvider as string | undefined) ||
        (options?.detailContext?.preferredProvider as string | undefined);
      const preferredLink =
        (options?.params?.preferredLink as string | undefined) ||
        (options?.detailContext?.preferredLink as string | undefined);

      return await withTimeout(
        resolveTmdbStream({
          type: tmdbTarget.type,
          tmdbId: tmdbTarget.tmdbId,
          ...(season !== undefined && Number.isFinite(season) ? { season } : {}),
          ...(episode !== undefined && Number.isFinite(episode) ? { episode } : {}),
          preferredProvider,
          preferredLink,
          language: options?.language,
          serverId: options?.serverId,
        }),
        STREAM_RESOLVE_TIMEOUT_MS,
        new Error("Error al obtener la URL del video"),
      );
    }

    const providerHint =
      (options?.params?.provider as string | undefined) ||
      (options?.detailContext?.provider as string | undefined);
    const activeCookieProvider = await getActiveProviderId();
    const stored = providerHint
      ? get(providerHint, link)
      : get(activeCookieProvider, link) || getAny(link);
    const explicitProvider =
      providerHint ||
      stored?.provider ||
      inferProviderFromLink(link, options?.detailContext || options?.params);

    const mergedOptions: GetUrlOptions = {
      ...options,
      detailContext: {
        ...stored?.context,
        ...options?.detailContext,
        provider: explicitProvider,
      },
      params: {
        ...stored?.context,
        ...options?.params,
        provider: explicitProvider,
      },
    };

    const driver = await getActiveDriver(explicitProvider);
    return await attempts([
      {
        execute: () =>
          withTimeout(
            driver.getUrl(link, mergedOptions),
            STREAM_RESOLVE_TIMEOUT_MS,
            new Error("Error al obtener la URL del video"),
          ),
        attempts: STREAM_RESOLVE_ATTEMPTS,
        delay: 0,
      },
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[getMovieUrl] Error resolving stream for '${link}':`, err);
    return { error: message };
  }
}

export async function findAlternateProvidersAction(
  input: FindAlternateProvidersInput,
): Promise<FindAlternateProvidersResult | { error: string }> {
  try {
    const parsedTmdbId =
      typeof input.tmdbId === "number"
        ? input.tmdbId
        : typeof input.tmdbId === "string" && /^\d+$/.test(input.tmdbId)
          ? Number.parseInt(input.tmdbId, 10)
          : undefined;
    if (
      parsedTmdbId &&
      (input.type === "movie" || input.type === "pelicula" || input.type === "serie")
    ) {
      const normalizedType = input.type === "serie" ? "serie" : "movie";
      const parsedSeason =
        typeof input.season === "number" && Number.isInteger(input.season) && input.season > 0
          ? input.season
          : typeof input.season === "string" && /^\d+$/.test(input.season)
            ? Number.parseInt(input.season, 10)
            : undefined;
      const parsedEpisode =
        typeof input.episode === "number" && Number.isInteger(input.episode) && input.episode > 0
          ? input.episode
          : typeof input.episode === "string" && /^\d+$/.test(input.episode)
            ? Number.parseInt(input.episode, 10)
            : undefined;

      const alternatives = await resolveTmdbSources({
        type: normalizedType,
        tmdbId: parsedTmdbId,
        title: input.title,
        originalTitle: input.originalTitle,
        alternativeTitles: input.alternativeTitles,
        year: input.year !== undefined ? String(input.year) : undefined,
        imdbId: input.imdbId,
        ...(parsedSeason ? { season: parsedSeason } : {}),
        ...(parsedEpisode ? { episode: parsedEpisode } : {}),
      });
      return { query: input.title, alternatives };
    }
    return await findAlternateProviders(input);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      `[findAlternateProvidersAction] Error searching alternatives for '${input.title}':`,
      err,
    );
    return { error: message };
  }
}

export async function resolveAlternateStreamAction(
  input: ResolveAlternateStreamInput,
): Promise<Url | { error: string }> {
  try {
    return await withTimeout(
      resolveAlternateStream(input),
      STREAM_RESOLVE_TIMEOUT_MS,
      new Error(`Tiempo agotado al obtener el video desde ${input.provider}`),
    );
  } catch (err) {
    console.error(
      `[resolveAlternateStreamAction] Error resolving '${input.link}' on '${input.provider}':`,
      err,
    );
    if (err instanceof AlternateEpisodeNotFoundError) {
      return { error: err.message };
    }
    const rawMessage = err instanceof Error ? err.message : String(err);
    if (rawMessage.toLowerCase().includes("tiempo agotado") || rawMessage.toLowerCase().includes("timeout")) {
      return { error: "El servidor no respondió a tiempo" };
    }
    return { error: "No disponible en este servidor" };
  }
}
