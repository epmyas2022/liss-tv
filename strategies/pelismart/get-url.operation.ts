import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  VidurlResolverError,
  resolveVidurlStreams,
  verifyHlsManifestHealth,
} from "@/strategies/_shared/embed69/vidurl.resolver";
import type { StreamHealthChecker } from "@/strategies/_shared/embed69/types";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  type HosterExtractor,
} from "@/strategies/_shared/extractors/index";
import { PELISMART_BASE_URL, PelismartError, pelismartFetch } from "./client";
import type { PelismartEpisodeApiResponse } from "./types";

export interface PelismartGetUrlDeps {
  fetchFn?: typeof fetch;
  extractors?: readonly HosterExtractor[];
  validateStream?: StreamHealthChecker;
}

export function extractVidurlFromHtml(html: string): string | null {
  const dataUrlMatch = html.match(/data-url=["']([^"']*\/vidurl\/[^"']+)["']/i);
  if (dataUrlMatch) return dataUrlMatch[1];

  const iframeMatch = html.match(/<iframe[^>]+src=["']([^"']*\/vidurl\/[^"']+)["']/i);
  if (iframeMatch) return iframeMatch[1];

  const changeServerMatch = html.match(/changeServer\(['"]([^'"]*\/vidurl\/[^'"]+)['"]/i);
  if (changeServerMatch) return changeServerMatch[1];

  return null;
}

function toCoordinate(value: unknown): string | number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  return undefined;
}

function resolveSlug(path: string, options?: GetUrlOptions): string {
  const fromOptions =
    (options?.params?.slug as string | undefined) ??
    (options?.detailContext?.slug as string | undefined);
  if (fromOptions) return fromOptions;

  return path
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/[?#].*$/, "")
    .replace(/^\/?(?:serie|pelicula|anime)\//i, "")
    .replace(/\/player\/?$/i, "")
    .replace(/\/+$/, "");
}

function buildPageReferer(path: string): string {
  if (path.startsWith("http")) return path;
  return `${PELISMART_BASE_URL}${path.startsWith("/") ? "" : "/"}${path}`;
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn: typeof fetch;
  private readonly extractors: readonly HosterExtractor[];
  private readonly validateStream: StreamHealthChecker;

  constructor(deps: PelismartGetUrlDeps = {}) {
    this.fetchFn = deps.fetchFn ?? fetch;
    this.extractors = deps.extractors ?? DEFAULT_HOSTER_EXTRACTORS;
    this.validateStream =
      deps.validateStream ??
      ((m3u8Url, referer) => verifyHlsManifestHealth(m3u8Url, referer, this.fetchFn));
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const vidurlTarget = await this.resolveVidurlTarget(path, options);
    const vidurlRes = await pelismartFetch(
      vidurlTarget,
      { headers: { Referer: buildPageReferer(path) } },
      this.fetchFn,
    );
    const html = await vidurlRes.text();

    const preferredLanguage =
      options?.language || (options?.params?.lang as string | undefined) || "LAT";

    try {
      return await resolveVidurlStreams(html, {
        defaultReferer: `${PELISMART_BASE_URL}/`,
        preferredLanguage,
        extractors: this.extractors,
        fetchFn: this.fetchFn,
        validateStream: this.validateStream,
        logPrefix: "[Pelismart]",
        sourceLabel: vidurlTarget,
      });
    } catch (err) {
      if (err instanceof VidurlResolverError) {
        throw new PelismartError(err.message);
      }
      throw err;
    }
  }

  private async resolveEpisodeVidurl(
    slug: string,
    season: string | number,
    episode: string | number,
    isAnimeHint: boolean,
  ): Promise<string> {
    const primaryKind: "serie" | "anime" = isAnimeHint ? "anime" : "serie";
    const fallbackKind: "serie" | "anime" = isAnimeHint ? "serie" : "anime";

    const tryKind = async (kind: "serie" | "anime"): Promise<string | null> => {
      const apiPath = `/api/episodio/${kind}/${encodeURIComponent(slug)}/${season}/${episode}`;
      const res = await pelismartFetch(
        apiPath,
        {
          headers: {
            Accept: "application/json",
            Referer: `${PELISMART_BASE_URL}/${kind}/${encodeURIComponent(slug)}`,
          },
        },
        this.fetchFn,
      );
      const data = (await res.json()) as PelismartEpisodeApiResponse;
      return data.html ? extractVidurlFromHtml(data.html) : null;
    };

    for (const kind of [primaryKind, fallbackKind]) {
      try {
        const found = await tryKind(kind);
        if (found) return found;
      } catch {
        // Try alternate kind before failing
      }
    }

    throw new PelismartError(
      `[Pelismart] Episode player endpoint not found for ${slug} ${season}x${episode}`,
    );
  }

  private async resolveVidurlTarget(
    path: string,
    options?: GetUrlOptions,
  ): Promise<string> {
    if (path.includes("/vidurl/")) {
      return path;
    }

    const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
    const season =
      toCoordinate(options?.season) ??
      toCoordinate(options?.detailContext?.season) ??
      toCoordinate(options?.params?.season) ??
      hashMatch?.[1];
    const episode =
      toCoordinate(options?.episode) ??
      toCoordinate(options?.detailContext?.episode) ??
      toCoordinate(options?.params?.episode) ??
      hashMatch?.[2];

    if (season !== undefined && episode !== undefined) {
      const slug = resolveSlug(path, options);
      const isAnimeHint =
        options?.detailContext?.upstreamType === "anime" ||
        options?.params?.upstreamType === "anime" ||
        path.includes("/anime/");
      return this.resolveEpisodeVidurl(slug, season, episode, isAnimeHint);
    }

    const contextVidurl = options?.detailContext?.vidurl;
    if (typeof contextVidurl === "string" && contextVidurl.includes("/vidurl/")) {
      return contextVidurl;
    }

    const movieRes = await pelismartFetch(path, {}, this.fetchFn);
    const movieHtml = await movieRes.text();
    const extracted = extractVidurlFromHtml(movieHtml);
    if (extracted) {
      return extracted;
    }

    throw new PelismartError(`[Pelismart] Unable to locate /vidurl/ player for ${path}`);
  }
}
