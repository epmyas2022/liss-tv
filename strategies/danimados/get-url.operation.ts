import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  findHosterExtractor,
  formatDirectVideoProxyUrl,
  formatM3u8ProxyUrl,
  type HosterExtractor,
} from "@/strategies/_shared/extractors/index";
import { DanimadosError, danimadosFetch } from "./client";
import { extractDanimadosSlug } from "./get-detail.operation";
import {
  DANIMADOS_BASE_URL,
  DANIMADOS_PROVIDER_ID,
  type DanimadosAjaxResponse,
  type DanimadosPlayerOption,
} from "./types";

export interface DanimadosGetUrlDeps {
  fetchFn?: typeof fetch;
  extractors?: readonly HosterExtractor[];
}

export function extractDanimadosPlayerOptions(html: string): DanimadosPlayerOption[] {
  const matches = html.matchAll(
    /data-type=["'](tv|movie)["'][^>]*data-post=["'](\d+)["'][^>]*data-nume=["'](\d+)["']|data-post=["'](\d+)["'][^>]*data-nume=["'](\d+)["']/gi,
  );
  const options: DanimadosPlayerOption[] = [];
  const seen = new Set<string>();
  for (const m of matches) {
    const type: "tv" | "movie" = m[1] === "movie" ? "movie" : "tv";
    const postId = m[2] ?? m[4];
    const nume = m[3] ?? m[5];
    if (!postId || !nume) continue;
    const key = `${postId}:${nume}`;
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({ postId, nume, type });
  }
  return options;
}

export function toArchiveDirectMp4Url(embedUrl: string): string | null {
  if (!/archive\.org\/(?:embed|details)\//i.test(embedUrl)) return null;
  return embedUrl.replace(/\/(?:embed|details)\//i, "/download/");
}

function toPositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn: typeof fetch;
  private readonly extractors: readonly HosterExtractor[];

  constructor(deps: DanimadosGetUrlDeps = {}) {
    this.fetchFn = deps.fetchFn ?? fetch;
    this.extractors = deps.extractors ?? DEFAULT_HOSTER_EXTRACTORS;
  }

  private resolveEpisodeUrl(path: string, options?: GetUrlOptions): string {
    const ctxUrl = options?.detailContext?.episodeUrl ?? options?.params?.episodeUrl;
    if (typeof ctxUrl === "string" && ctxUrl.startsWith("http")) return ctxUrl;

    const slug = extractDanimadosSlug(path);
    const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
    const season =
      toPositiveInt(options?.season) ??
      toPositiveInt(options?.detailContext?.season) ??
      toPositiveInt(options?.params?.season) ??
      (hashMatch ? Number.parseInt(hashMatch[1], 10) : 1);
    const episode =
      toPositiveInt(options?.episode) ??
      toPositiveInt(options?.detailContext?.episode) ??
      toPositiveInt(options?.params?.episode) ??
      (hashMatch ? Number.parseInt(hashMatch[2], 10) : 1);

    return `${DANIMADOS_BASE_URL}/episodios/${encodeURIComponent(slug)}-${season}x${episode}/`;
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const episodeUrl = this.resolveEpisodeUrl(path, options);
    const html = await danimadosFetch(episodeUrl, { fetchFn: this.fetchFn });
    const playerOptions = extractDanimadosPlayerOptions(html);

    if (playerOptions.length === 0) {
      throw new DanimadosError(
        `[${DANIMADOS_PROVIDER_ID}] No player options found for ${episodeUrl}`,
        404,
      );
    }

    const resolved: { url: string; referer: string }[] = [];
    for (const opt of playerOptions) {
      if (resolved.length >= 2) break;
      try {
        const raw = await danimadosFetch("/wp-admin/admin-ajax.php", {
          method: "POST",
          body: `action=doo_player_ajax&post=${encodeURIComponent(opt.postId)}&nume=${encodeURIComponent(opt.nume)}&type=${opt.type}`,
          headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
          referer: episodeUrl,
          fetchFn: this.fetchFn,
        });
        const parsed = JSON.parse(raw) as DanimadosAjaxResponse;
        const embedUrl = parsed.embed_url?.replace(/\\\//g, "/").trim();
        if (!embedUrl || !embedUrl.startsWith("http")) continue;

        const archiveMp4 = toArchiveDirectMp4Url(embedUrl);
        if (archiveMp4) {
          const health = await checkDirectVideoHealth(
            archiveMp4,
            "https://archive.org/",
            this.fetchFn,
          );
          if (health.status === "healthy" || health.status === "transient_failure") {
            resolved.push({
              url: formatDirectVideoProxyUrl(archiveMp4, "https://archive.org/"),
              referer: "https://archive.org/",
            });
          }
          continue;
        }

        const extractor = findHosterExtractor("", embedUrl, this.extractors);
        if (!extractor) continue;
        const streamUrl = await extractor.extract(embedUrl, {
          referer: `${DANIMADOS_BASE_URL}/`,
          fetchFn: this.fetchFn,
        });
        if (!streamUrl) continue;

        const origin = `${new URL(embedUrl).origin}/`;
        const health = await checkHlsManifestHealth(streamUrl, origin, this.fetchFn);
        if (health.status === "healthy" || health.status === "transient_failure") {
          resolved.push({
            url: formatM3u8ProxyUrl(streamUrl, health.effectiveReferer ?? origin),
            referer: health.effectiveReferer ?? origin,
          });
        }
      } catch (err) {
        console.warn(`[Danimados] Failed option ${opt.postId}:${opt.nume}:`, err);
      }
    }

    if (resolved.length === 0) {
      throw new DanimadosError(
        `[${DANIMADOS_PROVIDER_ID}] Could not extract any playable stream for ${episodeUrl}`,
        422,
      );
    }

    return {
      url: resolved[0].url,
      fallbackUrl: resolved[1]?.url,
      directSegments: false,
      headers: { Referer: resolved[0].referer },
    };
  }
}
