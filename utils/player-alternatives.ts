import type { FindAlternateProvidersInput } from "@/services/cross-provider.service";
import type { MoviePreview } from "@/types/movie";

export function buildAlternateProvidersInputFromPreview(params: {
  preview: Pick<MoviePreview, "title" | "link" | "context">;
  currentProvider?: string;
  season?: number;
  episode?: number;
}): FindAlternateProvidersInput {
  const { preview, currentProvider, season, episode } = params;

  const inferredType =
    season !== undefined || episode !== undefined || preview.link.includes("/serie/")
      ? "serie"
      : "movie";

  const tmdbIdRaw =
    preview.context?.tmdbId ?? preview.link.match(/tmdb--(\d+)/i)?.[1];
  const tmdbId =
    typeof tmdbIdRaw === "number"
      ? tmdbIdRaw
      : typeof tmdbIdRaw === "string" && /^\d+$/.test(tmdbIdRaw)
        ? Number.parseInt(tmdbIdRaw, 10)
        : undefined;

  const alternativeTitles = Array.isArray(preview.context?.alternativeTitles)
    ? preview.context.alternativeTitles
        .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        .map((entry) => entry.trim())
    : [];

  return {
    title: preview.title,
    type: inferredType,
    excludeProvider: currentProvider,
    season,
    episode,
    ...(tmdbId !== undefined ? { tmdbId } : {}),
    ...(typeof preview.context?.originalTitle === "string"
      ? { originalTitle: preview.context.originalTitle }
      : {}),
    ...(alternativeTitles.length > 0 ? { alternativeTitles } : {}),
    ...(typeof preview.context?.year === "string" || typeof preview.context?.year === "number"
      ? { year: preview.context.year }
      : {}),
    ...(typeof preview.context?.imdbId === "string"
      ? { imdbId: preview.context.imdbId }
      : {}),
  };
}
