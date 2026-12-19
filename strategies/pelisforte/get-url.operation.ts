import * as cheerio from "cheerio";
import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  extractHosterCandidateUrls,
  findHosterExtractor,
  formatDirectVideoProxyUrl,
  formatM3u8ProxyUrl,
  type DetailedStreamHealthChecker,
  type HosterMediaType,
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import { PelisforteError, pelisforteFetch, resolveMp4NuRedirect } from "./client";
import {
  extractPelisforteEmbed,
  getPelisforteServerPriority,
} from "./extractors";
import { toPelisforteUpstreamUrl } from "./get-detail.operation";
import {
  PELISFORTE_BASE_URL,
  PELISFORTE_PROVIDER_ID,
  type PelisforteEmbedOption,
} from "./types";

const MAX_RESOLVED_STREAMS = 2;

export interface PelisforteGetUrlDeps {
  fetchFn?: typeof fetch;
  healthChecker?: StreamHealthChecker;
}

interface ResolvedStreamEntry {
  url: string;
  referer: string;
  mediaType: HosterMediaType;
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const n = Number.parseInt(value.trim(), 10);
    return n > 0 ? n : undefined;
  }
  return undefined;
}

function scoreLanguagePreference(language: string, preferredLang: string): number {
  const lower = language.toLowerCase();
  const pref = preferredLang.toLowerCase();
  if (pref.includes("lat") && lower.includes("latino")) return 0;
  if ((pref.includes("esp") || pref.includes("cas")) && lower.includes("castellano")) return 0;
  if (pref.includes("sub") && lower.includes("subtitul")) return 0;
  if (lower.includes("latino")) return 1;
  if (lower.includes("castellano")) return 2;
  if (lower.includes("subtitul")) return 3;
  return 4;
}

export function parsePelisforteEmbedOptions(html: string): PelisforteEmbedOption[] {
  const $ = cheerio.load(html);
  const options: PelisforteEmbedOption[] = [];
  const seenUrls = new Set<string>();

  $("a[href^='#options-']").each((idx, el) => {
    const $a = $(el);
    const targetId = ($a.attr("href") ?? "").replace(/^#/, "");
    if (!targetId) return;

    const $iframe = $(`#${targetId} iframe`).first();
    const iframeUrl = ($iframe.attr("data-src") || $iframe.attr("src") || "").trim();
    if (!iframeUrl || seenUrls.has(iframeUrl)) return;
    seenUrls.add(iframeUrl);

    const rawText = $a.text().replace(/\s+/g, " ").trim();
    const parts = rawText.split("-").map((s) => s.trim()).filter(Boolean);
    const serverLabel = parts[0] || rawText;
    const language = parts.slice(1).join(" ") || "Español Latino";

    options.push({
      index: idx,
      serverLabel,
      language,
      iframeUrl,
    });
  });

  if (options.length === 0) {
    $("iframe[src*='mp4.nu'], iframe[data-src*='mp4.nu']").each((idx, el) => {
      const iframeUrl = ($(el).attr("data-src") || $(el).attr("src") || "").trim();
      if (!iframeUrl || seenUrls.has(iframeUrl)) return;
      seenUrls.add(iframeUrl);
      options.push({
        index: idx,
        serverLabel: `Opción ${idx + 1}`,
        language: "Español Latino",
        iframeUrl,
      });
    });
  }

  return options;
}

function resolveTargetPageUrl(path: string, options?: GetUrlOptions): string {
  const episodeSlug =
    (options?.detailContext?.episodeSlug as string | undefined) ??
    (options?.params?.episodeSlug as string | undefined);
  if (episodeSlug) {
    const cleanEp = episodeSlug.replace(/^\/?episodio\//i, "").replace(/\/+$/, "");
    return `${PELISFORTE_BASE_URL}/episodio/${cleanEp}`;
  }

  const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
  const season =
    parsePositiveInt(options?.season) ??
    (hashMatch ? parsePositiveInt(hashMatch[1]) : undefined) ??
    parsePositiveInt(options?.detailContext?.season);
  const episode =
    parsePositiveInt(options?.episode) ??
    (hashMatch ? parsePositiveInt(hashMatch[2]) : undefined) ??
    parsePositiveInt(options?.detailContext?.episode);

  const base = toPelisforteUpstreamUrl(path);
  if (season !== undefined && episode !== undefined && base.includes("/serie/")) {
    const slug = base
      .replace(/^https?:\/\/[^/]+\/serie\//i, "")
      .replace(/-\d{8,}$/, "")
      .replace(/\/+$/, "");
    return `${PELISFORTE_BASE_URL}/episodio/${slug}-${season}x${episode}`;
  }

  return base;
}

function formatProxyUrl(stream: ResolvedStreamEntry): string {
  if (stream.mediaType === "mp4") {
    return formatDirectVideoProxyUrl(stream.url, stream.referer);
  }
  return formatM3u8ProxyUrl(stream.url, stream.referer, false);
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn?: typeof fetch;
  private readonly healthChecker?: StreamHealthChecker;

  constructor(deps?: PelisforteGetUrlDeps) {
    this.fetchFn = deps?.fetchFn;
    this.healthChecker = deps?.healthChecker;
  }

  private buildHealthChecker(mediaType: HosterMediaType): DetailedStreamHealthChecker {
    if (this.healthChecker) {
      const custom = this.healthChecker;
      return async (url, referer) => {
        const ok = await custom(url, referer);
        return ok
          ? { status: "healthy", effectiveReferer: referer }
          : { status: "dead", reason: "custom-health-checker" };
      };
    }
    if (mediaType === "mp4") {
      return (url, referer) => checkDirectVideoHealth(url, referer, this.fetchFn);
    }
    return (url, referer) => checkHlsManifestHealth(url, referer, this.fetchFn);
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const pageUrl = resolveTargetPageUrl(path, options);
    const html = await pelisforteFetch(pageUrl, { fetchFn: this.fetchFn });
    const rawOptions = parsePelisforteEmbedOptions(html);

    if (rawOptions.length === 0) {
      throw new PelisforteError(
        `[${PELISFORTE_PROVIDER_ID}] No player embed options found for ${pageUrl}`,
        404,
      );
    }

    const preferredLang =
      options?.language || (options?.params?.lang as string | undefined) || "LAT";

    const prioritized = [...rawOptions].sort((a, b) => {
      const langDiff =
        scoreLanguagePreference(a.language, preferredLang) -
        scoreLanguagePreference(b.language, preferredLang);
      if (langDiff !== 0) return langDiff;
      const serverDiff =
        getPelisforteServerPriority(a.serverLabel) -
        getPelisforteServerPriority(b.serverLabel);
      if (serverDiff !== 0) return serverDiff;
      return a.index - b.index;
    });

    const resolvedStreams: ResolvedStreamEntry[] = [];
    let unverifiedFallback: ResolvedStreamEntry | null = null;
    const seenUrls = new Set<string>();

    for (const opt of prioritized) {
      if (resolvedStreams.length >= MAX_RESOLVED_STREAMS) break;

      const embedUrl = await resolveMp4NuRedirect(opt.iframeUrl, pageUrl, this.fetchFn);
      if (!embedUrl) continue;

      // 1. Try PelisForte native hoster extractors (OK.ru, Vidara, OkHD)
      const nativeStream = await extractPelisforteEmbed(embedUrl, this.fetchFn);
      if (nativeStream && !seenUrls.has(nativeStream.url)) {
        seenUrls.add(nativeStream.url);
        const health = await this.buildHealthChecker("hls")(
          nativeStream.url,
          nativeStream.referer,
        );
        if (health.status === "healthy") {
          resolvedStreams.push({
            url: nativeStream.url,
            referer: health.effectiveReferer || nativeStream.referer,
            mediaType: "hls",
          });
          continue;
        }
        if (health.status === "transient_failure" && !unverifiedFallback) {
          unverifiedFallback = {
            url: nativeStream.url,
            referer: nativeStream.referer,
            mediaType: "hls",
          };
        }
        continue;
      }

      // 2. Fallback to shared hoster extractors (Streamwish, DoodStream, Vimeos, etc.)
      const sharedExtractor = findHosterExtractor(
        opt.serverLabel,
        embedUrl,
        DEFAULT_HOSTER_EXTRACTORS,
      );
      if (!sharedExtractor) continue;

      let embedOrigin = pageUrl;
      try {
        embedOrigin = `${new URL(embedUrl).origin}/`;
      } catch {
        // Keep pageUrl fallback
      }

      const mediaType: HosterMediaType = sharedExtractor.mediaType ?? "hls";
      const candidates = await extractHosterCandidateUrls(sharedExtractor, embedUrl, {
        referer: embedOrigin,
        fetchFn: this.fetchFn,
      });

      for (const candidateUrl of candidates) {
        if (seenUrls.has(candidateUrl)) continue;
        seenUrls.add(candidateUrl);
        const health = await this.buildHealthChecker(mediaType)(candidateUrl, embedOrigin);
        if (health.status === "healthy") {
          resolvedStreams.push({
            url: candidateUrl,
            referer: health.effectiveReferer || embedOrigin,
            mediaType,
          });
          break;
        }
        if (health.status === "transient_failure" && !unverifiedFallback) {
          unverifiedFallback = {
            url: candidateUrl,
            referer: embedOrigin,
            mediaType,
          };
        }
      }
    }

    if (resolvedStreams.length === 0 && unverifiedFallback) {
      resolvedStreams.push(unverifiedFallback);
    }

    if (resolvedStreams.length === 0) {
      throw new PelisforteError(
        `[${PELISFORTE_PROVIDER_ID}] Could not extract any playable stream for ${pageUrl}`,
        422,
      );
    }

    const primary = resolvedStreams[0];
    const fallback = resolvedStreams[1];

    return {
      url: formatProxyUrl(primary),
      ...(fallback ? { fallbackUrl: formatProxyUrl(fallback) } : {}),
      referer: primary.referer,
      directSegments: false,
      headers: {
        Referer: primary.referer,
      },
    };
  }
}
