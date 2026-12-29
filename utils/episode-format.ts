import type { Episode } from "@/types/movie";

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return parsed > 0 ? parsed : undefined;
    }
  }
  return undefined;
}

function padTwoDigits(num: number): string {
  return String(num).padStart(2, "0");
}

export function formatEpisodeNumber(
  ep: Pick<Episode, "numberEpisode" | "context" | "link">,
  fallbackIndex = 0,
): string {
  const ctxEpisode = parsePositiveInt(ep.context?.episode);
  if (ctxEpisode !== undefined) {
    return padTwoDigits(ctxEpisode);
  }

  const raw = ep.numberEpisode?.trim() ?? "";
  if (raw) {
    const sxeMatch = raw.match(/\d+\s*[xX]\s*(\d+)/);
    if (sxeMatch) {
      return padTwoDigits(Number.parseInt(sxeMatch[1], 10));
    }

    const seMatch = raw.match(/s\d+\s*[-_ ]?\s*e(\d+)/i);
    if (seMatch) {
      return padTwoDigits(Number.parseInt(seMatch[1], 10));
    }

    const plainMatch = raw.match(/(\d+)/);
    if (plainMatch) {
      return padTwoDigits(Number.parseInt(plainMatch[1], 10));
    }
  }

  const hashMatch = ep.link?.match(/#s\d+-e(\d+)/i);
  if (hashMatch) {
    return padTwoDigits(Number.parseInt(hashMatch[1], 10));
  }

  return padTwoDigits(Math.max(1, fallbackIndex + 1));
}

export function formatSeasonLabel(rawSeason: string, fallbackIndex = 0): string {
  const trimmed = rawSeason?.trim() ?? "";
  if (!trimmed) {
    return `Temporada ${fallbackIndex + 1}`;
  }

  if (/^\d+$/.test(trimmed)) {
    return `Temporada ${trimmed}`;
  }

  const seasonWordMatch = trimmed.match(/^(?:temporada|season)\s*(\d+)$/i);
  if (seasonWordMatch) {
    return `Temporada ${seasonWordMatch[1]}`;
  }

  return trimmed;
}
