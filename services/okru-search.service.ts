import type { MediaType } from "@/types/movie";
import {
  fetchOkRuMetadata,
  type OkRuVideoMetadata,
} from "@/strategies/_shared/extractors/okru.extractor";

const DDG_HTML_ENDPOINT = "https://html.duckduckgo.com/html/";
const DDG_TIMEOUT_MS = 8_000;
const MAX_CANDIDATE_IDS = 6;
const MIN_MOVIE_DURATION_SECONDS = 45 * 60;
const MIN_SERIE_DURATION_SECONDS = 12 * 60;

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const RATE_LIMIT_WARNING =
  "DuckDuckGo limitó temporalmente las búsquedas automáticas. Pega directamente el enlace o <iframe> desde OK.ru.";

const NETWORK_WARNING =
  "No se pudo consultar DuckDuckGo en este momento. Pega directamente el enlace o <iframe> desde OK.ru.";

const CHALLENGE_REGEX =
  /anomaly-modal|bots use duckduckgo|captcha|challenge-form|cf-challenge|please complete the following/i;

const OKRU_ID_PATTERNS: readonly RegExp[] = [
  /ok\.ru\/(?:video|videoembed)\/(\d{6,16})/gi,
  /ok\.ru%2F(?:video|videoembed)%2F(\d{6,16})/gi,
];

export interface OkRuSuggestion {
  videoId: string;
  embedUrl: string;
  title: string;
  durationSeconds: number | null;
  hasHls: boolean;
  maxQualityHeight: number | null;
  availableQualities: string[];
}

export interface SearchOkRuInput {
  title: string;
  year?: string;
  mediaType: MediaType;
  runtimeMinutes?: number;
  season?: number;
  episode?: number;
}

export interface SearchOkRuResult {
  suggestions: OkRuSuggestion[];
  warning?: string;
}

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

function buildSearchQuery(input: SearchOkRuInput, includeLatino: boolean): string {
  const parts: string[] = ["site:ok.ru/video", input.title.trim()];

  if (
    input.mediaType === "serie" &&
    typeof input.season === "number" &&
    input.season > 0 &&
    typeof input.episode === "number" &&
    input.episode > 0
  ) {
    parts.push(`S${padTwo(input.season)}E${padTwo(input.episode)}`);
  } else if (input.year && /^\d{4}$/.test(input.year.trim())) {
    parts.push(input.year.trim());
  }

  if (includeLatino) {
    parts.push("latino");
  }

  return parts.join(" ");
}

function extractUniqueOkRuVideoIds(html: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];

  for (const pattern of OKRU_ID_PATTERNS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null) {
      const id = match[1];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= MAX_CANDIDATE_IDS) {
        return ids;
      }
    }
  }

  return ids;
}

interface DdgQueryOutcome {
  ids: string[];
  warning?: string;
}

async function queryDuckDuckGoIds(
  query: string,
  fetchFn: typeof fetch,
): Promise<DdgQueryOutcome> {
  const url = `${DDG_HTML_ENDPOINT}?q=${encodeURIComponent(query)}`;

  let html: string;
  try {
    const res = await fetchFn(url, {
      headers: {
        "User-Agent": DESKTOP_USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "es-419,es;q=0.9,en;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(DDG_TIMEOUT_MS),
    });

    if (res.status === 202 || res.status === 403 || res.status === 429) {
      await res.body?.cancel().catch(() => undefined);
      return { ids: [], warning: RATE_LIMIT_WARNING };
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ids: [], warning: NETWORK_WARNING };
    }

    html = await res.text();
  } catch {
    return { ids: [], warning: NETWORK_WARNING };
  }

  if (CHALLENGE_REGEX.test(html)) {
    return { ids: [], warning: RATE_LIMIT_WARNING };
  }

  return { ids: extractUniqueOkRuVideoIds(html) };
}

function normalizeWords(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1);
}

function scoreSuggestion(
  meta: OkRuVideoMetadata,
  input: SearchOkRuInput,
): number {
  let score = 0;

  if (meta.hlsUrls.length > 0) {
    score += 10;
  }

  if (meta.maxQualityHeight !== null) {
    if (meta.maxQualityHeight >= 1080) {
      score += 20;
    } else if (meta.maxQualityHeight >= 720) {
      score += 12;
    } else if (meta.maxQualityHeight >= 480) {
      score += 4;
    } else if (meta.maxQualityHeight <= 360) {
      score -= 15;
    }
  }

  const minExpectedSeconds =
    input.mediaType === "movie"
      ? MIN_MOVIE_DURATION_SECONDS
      : MIN_SERIE_DURATION_SECONDS;

  if (meta.durationSeconds !== null) {
    if (meta.durationSeconds < minExpectedSeconds) {
      score -= 80;
    } else if (
      typeof input.runtimeMinutes === "number" &&
      input.runtimeMinutes > 0
    ) {
      const targetSeconds = input.runtimeMinutes * 60;
      const diffMinutes = Math.abs(meta.durationSeconds - targetSeconds) / 60;
      if (diffMinutes <= 5) {
        score += 50;
      } else if (diffMinutes <= 15) {
        score += 30;
      } else if (diffMinutes <= 30) {
        score += 10;
      } else {
        score -= Math.min(40, diffMinutes);
      }
    } else {
      score += 15;
    }
  }

  const candidateTitle = meta.title;
  const targetYear = input.year?.trim();
  if (targetYear && /^\d{4}$/.test(targetYear)) {
    if (candidateTitle.includes(targetYear)) {
      score += 25;
    } else {
      const otherYears = candidateTitle.match(/\b(?:19|20)\d{2}\b/g) ?? [];
      if (otherYears.some((year) => year !== targetYear)) {
        score -= 20;
      }
    }
  }

  const queryTokens = new Set(normalizeWords(input.title));
  const candidateTokens = new Set(normalizeWords(candidateTitle));
  if (queryTokens.size > 0) {
    let matches = 0;
    for (const token of queryTokens) {
      if (candidateTokens.has(token)) matches += 1;
    }
    score += Math.round((matches / queryTokens.size) * 20);
  }

  if (/\blatino\b/i.test(candidateTitle)) {
    score += 8;
  }

  if (/\b(?:trailer|tr[aá]iler|teaser|clip|escena|resumen)\b/i.test(candidateTitle)) {
    score -= 40;
  }

  return score;
}

export async function searchOkRuSuggestions(
  input: SearchOkRuInput,
  deps: { fetchFn?: typeof fetch } = {},
): Promise<SearchOkRuResult> {
  const title = input.title.trim();
  if (!title) {
    return { suggestions: [] };
  }

  const fetchFn = deps.fetchFn ?? fetch;

  let outcome = await queryDuckDuckGoIds(
    buildSearchQuery({ ...input, title }, true),
    fetchFn,
  );
  if (outcome.warning) {
    return { suggestions: [], warning: outcome.warning };
  }

  if (outcome.ids.length === 0) {
    outcome = await queryDuckDuckGoIds(
      buildSearchQuery({ ...input, title }, false),
      fetchFn,
    );
    if (outcome.warning) {
      return { suggestions: [], warning: outcome.warning };
    }
  }

  if (outcome.ids.length === 0) {
    return { suggestions: [] };
  }

  const settled = await Promise.allSettled(
    outcome.ids.map((videoId) =>
      fetchOkRuMetadata(`https://ok.ru/videoembed/${videoId}`, fetchFn),
    ),
  );

  const playable: { suggestion: OkRuSuggestion; score: number }[] = [];
  for (const item of settled) {
    if (item.status !== "fulfilled" || !item.value) continue;
    const meta = item.value;
    const hasHls = meta.hlsUrls.length > 0;
    if (!hasHls && !meta.mp4Url) continue;

    playable.push({
      suggestion: {
        videoId: meta.videoId,
        embedUrl: meta.embedUrl,
        title: meta.title || `OK.ru #${meta.videoId}`,
        durationSeconds: meta.durationSeconds,
        hasHls,
        maxQualityHeight: meta.maxQualityHeight,
        availableQualities: meta.availableQualities,
      },
      score: scoreSuggestion(meta, input),
    });
  }

  playable.sort((a, b) => b.score - a.score);

  return {
    suggestions: playable.map((entry) => entry.suggestion),
  };
}
