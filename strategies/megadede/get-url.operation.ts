import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  VidurlResolverError,
  decryptAesLink,
  resolveVidurlStreams,
} from "@/strategies/_shared/embed69/vidurl.resolver";
import type { StreamHealthChecker } from "@/strategies/_shared/embed69/types";
import { MEGADEDE_BASE_URL, MegadedeError, megadedeFetch } from "./client";
import type { MegadedeEpisodeApiResponse } from "./types";

export { decryptAesLink };

export interface MegadedeGetUrlDeps {
  validateStream?: StreamHealthChecker;
}

export class GetUrl implements StrategyGetUrl {
  private readonly validateStream?: StreamHealthChecker;

  constructor(deps: MegadedeGetUrlDeps = {}) {
    this.validateStream = deps.validateStream;
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const vidurlPath = await this.resolveVidurlPath(path, options);
    const pageReferer = path.startsWith("http")
      ? path
      : `${MEGADEDE_BASE_URL}${path.startsWith("/") ? "" : "/"}${path}`;

    const vidurlRes = await megadedeFetch(vidurlPath, {
      headers: { Referer: pageReferer },
    });
    const html = await vidurlRes.text();

    const preferredLanguage =
      options?.language || (options?.params?.lang as string | undefined) || "LAT";

    try {
      return await resolveVidurlStreams(html, {
        defaultReferer: `${MEGADEDE_BASE_URL}/`,
        preferredLanguage,
        validateStream: this.validateStream,
        logPrefix: "[Megadede]",
        sourceLabel: vidurlPath,
      });
    } catch (err) {
      if (err instanceof VidurlResolverError) {
        throw new MegadedeError(err.message);
      }
      throw err;
    }
  }

  private async resolveVidurlPath(path: string, options?: GetUrlOptions): Promise<string> {
    if (path.startsWith("/vidurl/")) {
      return path;
    }

    const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
    const season =
      options?.season ??
      options?.detailContext?.season ??
      options?.params?.season ??
      hashMatch?.[1];
    const episode =
      options?.episode ??
      options?.detailContext?.episode ??
      options?.params?.episode ??
      hashMatch?.[2];

    if (season !== undefined && episode !== undefined) {
      const slug =
        (options?.params?.slug as string | undefined) ??
        (options?.detailContext?.slug as string | undefined) ??
        path
          .replace(/^https?:\/\/[^/]+/, "")
          .replace(/^\/?(?:serie|pelicula|anime)\//, "")
          .replace(/\/player\/?$/i, "")
          .replace(/#.*$/, "")
          .replace(/\/+$/, "");

      const isAnimeHint =
        options?.detailContext?.upstreamType === "anime" ||
        options?.params?.upstreamType === "anime" ||
        path.includes("/anime/");

      const primaryKind = isAnimeHint ? "anime" : "serie";
      const fallbackKind = isAnimeHint ? "serie" : "anime";

      const fetchEpisodeVidurl = async (kind: "serie" | "anime"): Promise<string | null> => {
        const episodeApiUrl = `/api/episodio/${kind}/${encodeURIComponent(slug)}/${season}/${episode}`;
        const epRes = await megadedeFetch(episodeApiUrl, {
          headers: {
            Accept: "application/json",
            Referer: `${MEGADEDE_BASE_URL}/${kind}/${encodeURIComponent(slug)}`,
          },
        });
        const epData = (await epRes.json()) as MegadedeEpisodeApiResponse;
        const vidurlMatch = epData.html?.match(/data-url="(\/vidurl\/[^"]+)"/);
        return vidurlMatch ? vidurlMatch[1] : null;
      };

      try {
        const vidurl = await fetchEpisodeVidurl(primaryKind);
        if (vidurl) return vidurl;
      } catch {
        // Fallback to alternate kind below
      }

      try {
        const fallbackVidurl = await fetchEpisodeVidurl(fallbackKind);
        if (fallbackVidurl) return fallbackVidurl;
      } catch {
        // Handled by error throw below
      }

      throw new MegadedeError(
        `[Megadede] Episode player endpoint not found for ${slug} ${season}x${episode}`,
      );
    }

    const movieRes = await megadedeFetch(path);
    const html = await movieRes.text();
    const vidurlMatch =
      html.match(/changeServer\(['"](\/vidurl\/[^'"]+)['"]/i) ||
      html.match(/data-url="(\/vidurl\/[^"]+)"/i);

    if (vidurlMatch) {
      return vidurlMatch[1];
    }

    throw new MegadedeError(`[Megadede] Unable to locate /vidurl/ player for ${path}`);
  }
}
