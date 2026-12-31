import type { Database as DatabaseType } from "better-sqlite3";
import type { MediaType, Movies, StoredMovie } from "@/types/movie";
import { resolvePocketBaseUrl } from "@/services/v1-auth.service";
import {
  getTmdbCatalog,
  getTmdbDetail,
  parseTmdbLink,
} from "@/services/tmdb.service";
import {
  deleteCustomSource,
  getCustomSourceCountsByEpisode,
  listAllCustomSources,
  listCustomSources,
  upsertCustomSource,
  type CustomSourceRecord,
  type CustomSourceTarget,
  type ListAllCustomSourcesFilters,
} from "./custom-source.store";
import {
  CustomSourceError,
  previewCustomSourceInput,
  validateAndProbeCustomSource,
  type CustomSourcePreview,
  type ValidatedCustomSource,
} from "./custom-source.service";
import {
  searchOkRuSuggestions,
  type SearchOkRuInput,
  type SearchOkRuResult,
} from "./okru-search.service";
import {
  dismissPendingReview,
  listPendingReviews,
  markPendingReviewResolved,
  recordPendingReview,
  type ListPendingReviewsFilters,
  type PendingReviewRecord,
} from "./pending-review.store";

const PB_SESSION_TIMEOUT_MS = 10_000;
const DEFAULT_LANGUAGE = "Latino";
const MAX_LABEL_LENGTH = 80;
const MAX_LANGUAGE_LENGTH = 32;
const MAX_SEARCH_ITEMS = 10;
const MAX_PLAYBACK_ERROR_LENGTH = 240;
const MAX_REPORT_TITLE_LENGTH = 200;
const MAX_REPORT_YEAR_LENGTH = 16;
const MAX_REPORT_POSTER_LENGTH = 500;
const MAX_REPORT_PROVIDER_LENGTH = 80;

const UNAUTHORIZED_ERROR =
  "Debes iniciar sesión con permisos para administrar fuentes personalizadas.";

export interface VerifiedPbSession {
  valid: boolean;
  email?: string;
}

export interface TmdbAdminSearchItem {
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  year: string;
  image: string;
  rating: string;
}

export interface TmdbAdminEpisodeItem {
  season: number;
  episode: number;
  title: string;
  numberEpisode: string;
  savedCount: number;
}

export interface TmdbAdminSeasonGroup {
  seasonNumber: number;
  name: string;
  episodes: TmdbAdminEpisodeItem[];
}

export interface TmdbAdminTargetDetail {
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  year: string;
  posterUrl: string;
  runtimeMinutes?: number;
  seasons: TmdbAdminSeasonGroup[];
  episodeCounts: Record<string, number>;
}

export interface CustomSourceManagerDeps {
  verifySession?: (token: string) => Promise<VerifiedPbSession>;
  fetchFn?: typeof fetch;
  pbUrl?: string;
  adminEmailsEnv?: string;
  db?: DatabaseType;
  validateAndProbe?: (rawInput: string) => Promise<ValidatedCustomSource>;
  previewSource?: (rawInput: string) => Promise<CustomSourcePreview>;
  searchOkRu?: (input: SearchOkRuInput) => Promise<SearchOkRuResult>;
  searchTmdbCatalog?: (query: string) => Promise<Movies>;
  fetchTmdbDetail?: (
    mediaType: MediaType,
    tmdbId: number,
  ) => Promise<Omit<StoredMovie, "link" | "updatedAt">>;
}

export interface AddCustomSourceManagerInput {
  mediaType: MediaType;
  tmdbId: number;
  season?: number;
  episode?: number;
  rawInput: string;
  language?: string;
  label?: string;
  mediaTitle?: string;
  mediaYear?: string;
  posterUrl?: string;
}

export interface ReportPlaybackFailureInput {
  mediaType: MediaType;
  tmdbId: number;
  season?: number;
  episode?: number;
  mediaTitle?: string;
  mediaYear?: string;
  posterUrl?: string;
  errorMessage?: string;
  provider?: string;
}

function readAdminEmailsConfig(override?: string): string {
  if (override !== undefined) return override;
  return process.env.CUSTOM_SOURCES_ADMIN_EMAILS ?? "";
}

export function isCustomSourceAdminEmail(
  email: string | undefined,
  adminEmailsEnv?: string,
): boolean {
  const configured = readAdminEmailsConfig(adminEmailsEnv)
    .split(/[,;\n]/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  if (configured.length === 0) {
    return true;
  }

  const normalizedEmail = email?.trim().toLowerCase();
  if (!normalizedEmail) {
    return false;
  }

  return configured.includes(normalizedEmail);
}

async function defaultVerifyPbSession(
  token: string,
  deps: CustomSourceManagerDeps,
): Promise<VerifiedPbSession> {
  const trimmed = token.trim();
  if (!trimmed) return { valid: false };

  const pbUrl = resolvePocketBaseUrl(deps.pbUrl);
  const fetchFn = deps.fetchFn ?? fetch;

  try {
    const response = await fetchFn(
      `${pbUrl}/api/collections/users/auth-refresh`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${trimmed}`,
        },
        cache: "no-store",
        signal: AbortSignal.timeout(PB_SESSION_TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { valid: false };
    }

    const payload = (await response.json().catch(() => null)) as {
      record?: { email?: unknown };
      model?: { email?: unknown };
    } | null;

    const rawEmail = payload?.record?.email ?? payload?.model?.email;
    const email =
      typeof rawEmail === "string" && rawEmail.trim()
        ? rawEmail.trim()
        : undefined;

    return { valid: true, email };
  } catch {
    return { valid: false };
  }
}

export async function canManageCustomSources(
  token: string | null,
  deps: CustomSourceManagerDeps = {},
): Promise<{ allowed: boolean; authenticated: boolean; email?: string }> {
  if (typeof token !== "string" || !token.trim()) {
    return { allowed: false, authenticated: false };
  }

  const verifier =
    deps.verifySession ?? ((t: string) => defaultVerifyPbSession(t, deps));
  const session = await verifier(token.trim());
  if (!session.valid) {
    return { allowed: false, authenticated: false };
  }

  const allowed = isCustomSourceAdminEmail(session.email, deps.adminEmailsEnv);
  if (!allowed) {
    return {
      allowed: false,
      authenticated: true,
      ...(session.email ? { email: session.email } : {}),
    };
  }

  return {
    allowed: true,
    authenticated: true,
    ...(session.email ? { email: session.email } : {}),
  };
}

function validateTarget(target: CustomSourceTarget): string | null {
  if (!target || (target.mediaType !== "movie" && target.mediaType !== "serie")) {
    return "Tipo de contenido inválido.";
  }
  if (!Number.isInteger(target.tmdbId) || target.tmdbId <= 0) {
    return "ID de TMDB inválido.";
  }
  if (target.mediaType === "serie") {
    if (
      !Number.isInteger(target.season) ||
      (target.season ?? 0) <= 0 ||
      !Number.isInteger(target.episode) ||
      (target.episode ?? 0) <= 0
    ) {
      return "Para series debes indicar temporada y episodio válidos.";
    }
  }
  return null;
}

function parseRuntimeMinutesFromDuration(duration?: string): number | undefined {
  if (typeof duration !== "string" || !duration.trim()) return undefined;
  const hoursMatch = duration.match(/(\d+)\s*h/i);
  const minsMatch = duration.match(/(\d+)\s*m/i);
  if (hoursMatch || minsMatch) {
    const hours = hoursMatch ? Number.parseInt(hoursMatch[1], 10) : 0;
    const mins = minsMatch ? Number.parseInt(minsMatch[1], 10) : 0;
    const total = hours * 60 + mins;
    return total > 0 ? total : undefined;
  }
  const plainMatch = duration.match(/(\d+)/);
  if (!plainMatch) return undefined;
  const parsed = Number.parseInt(plainMatch[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parsePositiveInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : null;
  }
  return null;
}

export function buildTmdbAdminTargetDetail(
  mediaType: MediaType,
  tmdbId: number,
  detail: Omit<StoredMovie, "link" | "updatedAt">,
  episodeCounts: Record<string, number>,
): TmdbAdminTargetDetail {
  const seasons: TmdbAdminSeasonGroup[] = [];

  if (mediaType === "serie" && Array.isArray(detail.episodes)) {
    for (let sIdx = 0; sIdx < detail.episodes.length; sIdx++) {
      const group = detail.episodes[sIdx];
      const firstEpSeason = parsePositiveInt(group.episodes?.[0]?.context?.season);
      const labelNumMatch = group.season?.match(/(\d+)/);
      const seasonNumber =
        firstEpSeason ??
        (labelNumMatch ? Number.parseInt(labelNumMatch[1], 10) : sIdx + 1);

      const mappedEpisodes: TmdbAdminEpisodeItem[] = (group.episodes ?? []).map(
        (ep, eIdx) => {
          const epSeason = parsePositiveInt(ep.context?.season) ?? seasonNumber;
          const epNumber =
            parsePositiveInt(ep.context?.episode) ??
            parsePositiveInt(ep.numberEpisode?.match(/x(\d+)/i)?.[1]) ??
            eIdx + 1;
          const key = `${epSeason}:${epNumber}`;
          return {
            season: epSeason,
            episode: epNumber,
            title: ep.title?.trim() || `Episodio ${epNumber}`,
            numberEpisode:
              ep.numberEpisode?.trim() ||
              `${epSeason}x${String(epNumber).padStart(2, "0")}`,
            savedCount: episodeCounts[key] ?? 0,
          };
        },
      );

      if (mappedEpisodes.length > 0) {
        seasons.push({
          seasonNumber,
          name: group.season?.trim() || `Temporada ${seasonNumber}`,
          episodes: mappedEpisodes,
        });
      }
    }
  }

  return {
    tmdbId,
    mediaType,
    title: detail.title?.trim() || `TMDB #${tmdbId}`,
    year: detail.year?.trim() ?? "",
    posterUrl: detail.image?.trim() || detail.backgroundImage?.trim() || "",
    runtimeMinutes: parseRuntimeMinutesFromDuration(detail.duration),
    seasons,
    episodeCounts,
  };
}

export async function listCustomSourcesForManager(
  token: string | null,
  target: CustomSourceTarget,
  deps: CustomSourceManagerDeps = {},
): Promise<{ sources: CustomSourceRecord[] } | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  const targetError = validateTarget(target);
  if (targetError) {
    return { error: targetError };
  }

  const sources = listCustomSources(target, { db: deps.db });
  return { sources };
}

export async function listAllCustomSourcesForManager(
  token: string | null,
  filters: ListAllCustomSourcesFilters = {},
  deps: CustomSourceManagerDeps = {},
): Promise<{ sources: CustomSourceRecord[] } | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  const safeFilters: ListAllCustomSourcesFilters = {
    ...(typeof filters?.search === "string" && filters.search.trim()
      ? { search: filters.search.trim() }
      : {}),
    ...(filters?.mediaType === "movie" || filters?.mediaType === "serie"
      ? { mediaType: filters.mediaType }
      : {}),
    ...(typeof filters?.minQualityHeight === "number" &&
    Number.isFinite(filters.minQualityHeight) &&
    filters.minQualityHeight > 0
      ? { minQualityHeight: filters.minQualityHeight }
      : {}),
  };

  const sources = listAllCustomSources(safeFilters, { db: deps.db });
  return { sources };
}

export async function getCustomSourceEpisodeCountsForManager(
  token: string | null,
  tmdbId: number,
  deps: CustomSourceManagerDeps = {},
): Promise<{ counts: Record<string, number> } | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
    return { error: "ID de TMDB inválido." };
  }

  return { counts: getCustomSourceCountsByEpisode(tmdbId, { db: deps.db }) };
}

export async function previewCustomSourceForManager(
  token: string | null,
  rawInput: string,
  deps: CustomSourceManagerDeps = {},
): Promise<{ preview: CustomSourcePreview } | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  if (typeof rawInput !== "string" || !rawInput.trim()) {
    return { error: "Pega un enlace o código <iframe> para previsualizar." };
  }

  const previewFn = deps.previewSource ?? previewCustomSourceInput;
  try {
    const preview = await previewFn(rawInput);
    return { preview };
  } catch (err) {
    if (err instanceof CustomSourceError) {
      return { error: err.message };
    }
    return {
      error:
        err instanceof Error
          ? err.message
          : "No se pudo previsualizar el enlace proporcionado.",
    };
  }
}

export async function addCustomSourceForManager(
  token: string | null,
  input: AddCustomSourceManagerInput,
  deps: CustomSourceManagerDeps = {},
): Promise<{ source: CustomSourceRecord } | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  const targetError = validateTarget({
    mediaType: input?.mediaType,
    tmdbId: input?.tmdbId,
    season: input?.season,
    episode: input?.episode,
  });
  if (targetError) {
    return { error: targetError };
  }

  if (typeof input.rawInput !== "string" || !input.rawInput.trim()) {
    return { error: "Pega un enlace o código <iframe> antes de guardar." };
  }

  const probe = deps.validateAndProbe ?? validateAndProbeCustomSource;
  let validated: ValidatedCustomSource;
  try {
    validated = await probe(input.rawInput);
  } catch (err) {
    if (err instanceof CustomSourceError) {
      return { error: err.message };
    }
    return {
      error:
        err instanceof Error
          ? err.message
          : "No se pudo validar el enlace proporcionado.",
    };
  }

  const language =
    (typeof input.language === "string" && input.language.trim()
      ? input.language.trim()
      : DEFAULT_LANGUAGE
    ).slice(0, MAX_LANGUAGE_LENGTH);
  const customLabel =
    typeof input.label === "string"
      ? input.label.trim().slice(0, MAX_LABEL_LENGTH)
      : "";
  const label = customLabel || `${validated.hostName} · ${language}`;

  const source = upsertCustomSource(
    {
      mediaType: input.mediaType,
      tmdbId: input.tmdbId,
      season: input.mediaType === "serie" ? input.season : 0,
      episode: input.mediaType === "serie" ? input.episode : 0,
      sourceUrl: validated.normalizedUrl,
      hostName: validated.hostName,
      language,
      label,
      videoTitle: validated.videoTitle,
      durationSeconds: validated.durationSeconds,
      maxQualityHeight: validated.maxQualityHeight,
      availableQualities: validated.availableQualities,
      mediaTitle: typeof input.mediaTitle === "string" ? input.mediaTitle.trim() : "",
      mediaYear: typeof input.mediaYear === "string" ? input.mediaYear.trim() : "",
      posterUrl: typeof input.posterUrl === "string" ? input.posterUrl.trim() : "",
      createdBy: access.email ?? "",
    },
    { db: deps.db },
  );

  try {
    markPendingReviewResolved(
      {
        mediaType: input.mediaType,
        tmdbId: input.tmdbId,
        season: input.mediaType === "serie" ? input.season : 0,
        episode: input.mediaType === "serie" ? input.episode : 0,
      },
      { db: deps.db },
    );
  } catch (err) {
    console.warn("[CustomSources] Failed to auto-resolve pending review:", err);
  }

  return { source };
}

export async function removeCustomSourceForManager(
  token: string | null,
  id: string,
  deps: CustomSourceManagerDeps = {},
): Promise<{ deleted: boolean } | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  if (typeof id !== "string" || !id.trim()) {
    return { error: "Identificador de fuente inválido." };
  }

  const deleted = deleteCustomSource(id.trim(), { db: deps.db });
  return { deleted };
}

export async function searchOkRuForManager(
  token: string | null,
  input: SearchOkRuInput,
  deps: CustomSourceManagerDeps = {},
): Promise<SearchOkRuResult | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  if (!input || typeof input.title !== "string" || !input.title.trim()) {
    return { error: "Ingresa un título válido para buscar en OK.ru." };
  }

  const searchFn = deps.searchOkRu ?? searchOkRuSuggestions;
  return searchFn(input);
}

export async function searchTmdbForCustomSourcesManager(
  token: string | null,
  query: string,
  deps: CustomSourceManagerDeps = {},
): Promise<{ items: TmdbAdminSearchItem[] } | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  if (typeof query !== "string" || !query.trim()) {
    return { items: [] };
  }

  const searchCatalog =
    deps.searchTmdbCatalog ??
    ((q: string) => getTmdbCatalog({ search: q, page: 1 }));

  try {
    const res = await searchCatalog(query.trim());
    const items: TmdbAdminSearchItem[] = [];
    for (const movie of res.movies ?? []) {
      const parsed = parseTmdbLink(movie.link);
      const tmdbId = parsed?.tmdbId ?? parsePositiveInt(movie.id);
      const mediaType: MediaType =
        parsed?.type ?? (movie.type === "serie" ? "serie" : "movie");
      if (!tmdbId) continue;

      items.push({
        tmdbId,
        mediaType,
        title: movie.title,
        year: movie.year ?? "",
        image: movie.image ?? "",
        rating: movie.rating ?? "",
      });
      if (items.length >= MAX_SEARCH_ITEMS) break;
    }
    return { items };
  } catch {
    return { error: "No se pudo buscar en TMDB en este momento." };
  }
}

export async function getTmdbTargetForCustomSourcesManager(
  token: string | null,
  mediaType: MediaType,
  tmdbId: number,
  deps: CustomSourceManagerDeps = {},
): Promise<{ target: TmdbAdminTargetDetail } | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  if (mediaType !== "movie" && mediaType !== "serie") {
    return { error: "Tipo de contenido inválido." };
  }
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) {
    return { error: "ID de TMDB inválido." };
  }

  const fetchDetail =
    deps.fetchTmdbDetail ??
    ((type: MediaType, id: number) => getTmdbDetail(type, id));

  try {
    const detail = await fetchDetail(mediaType, tmdbId);
    const counts =
      mediaType === "serie"
        ? getCustomSourceCountsByEpisode(tmdbId, { db: deps.db })
        : {};
    return {
      target: buildTmdbAdminTargetDetail(mediaType, tmdbId, detail, counts),
    };
  } catch {
    return { error: "No se pudo cargar la ficha desde TMDB." };
  }
}

export async function listPendingReviewsForManager(
  token: string | null,
  filters: ListPendingReviewsFilters = {},
  deps: CustomSourceManagerDeps = {},
): Promise<{ items: PendingReviewRecord[] } | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  const safeFilters: ListPendingReviewsFilters = {
    ...(typeof filters?.search === "string" && filters.search.trim()
      ? { search: filters.search.trim() }
      : {}),
    ...(filters?.mediaType === "movie" || filters?.mediaType === "serie"
      ? { mediaType: filters.mediaType }
      : {}),
    ...(filters?.status === "pending" ||
    filters?.status === "resolved" ||
    filters?.status === "dismissed"
      ? { status: filters.status }
      : {}),
  };

  return { items: listPendingReviews(safeFilters, { db: deps.db }) };
}

export async function dismissPendingReviewForManager(
  token: string | null,
  id: string,
  deps: CustomSourceManagerDeps = {},
): Promise<{ dismissed: boolean } | { error: string }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.allowed) {
    return { error: UNAUTHORIZED_ERROR };
  }

  if (typeof id !== "string" || !id.trim()) {
    return { error: "Identificador de pendiente inválido." };
  }

  const dismissed = dismissPendingReview(id.trim(), { db: deps.db });
  return { dismissed };
}

function sanitizeReportedPosterUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim().slice(0, MAX_REPORT_POSTER_LENGTH);
  if (!trimmed) return "";
  if (trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  return "";
}

export async function reportPlaybackFailureForUser(
  token: string | null,
  input: ReportPlaybackFailureInput,
  deps: CustomSourceManagerDeps = {},
): Promise<{ recorded: boolean }> {
  const access = await canManageCustomSources(token, deps);
  if (!access.authenticated) {
    return { recorded: false };
  }

  const provider =
    typeof input?.provider === "string"
      ? input.provider.trim().slice(0, MAX_REPORT_PROVIDER_LENGTH).toLowerCase()
      : "";
  if (provider.startsWith("stremio:")) {
    return { recorded: false };
  }

  const targetError = validateTarget({
    mediaType: input?.mediaType,
    tmdbId: input?.tmdbId,
    season: input?.season,
    episode: input?.episode,
  });
  if (targetError) {
    return { recorded: false };
  }

  const trimmedError =
    typeof input.errorMessage === "string"
      ? input.errorMessage.trim().slice(0, MAX_PLAYBACK_ERROR_LENGTH)
      : "";
  const formattedError = provider && trimmedError
    ? `${provider}: ${trimmedError}`
    : trimmedError || (provider ? `${provider}: error de reproducción` : "Error de reproducción");

  const mediaTitle =
    typeof input.mediaTitle === "string"
      ? input.mediaTitle.trim().slice(0, MAX_REPORT_TITLE_LENGTH)
      : "";
  const mediaYear =
    typeof input.mediaYear === "string"
      ? input.mediaYear.trim().slice(0, MAX_REPORT_YEAR_LENGTH)
      : "";
  const posterUrl = sanitizeReportedPosterUrl(input.posterUrl);

  const saved = recordPendingReview(
    {
      mediaType: input.mediaType,
      tmdbId: input.tmdbId,
      season: input.mediaType === "serie" ? input.season : undefined,
      episode: input.mediaType === "serie" ? input.episode : undefined,
      mediaTitle,
      mediaYear,
      posterUrl,
      reason: "playback_error",
      lastError: formattedError,
    },
    { db: deps.db },
  );

  return { recorded: Boolean(saved) };
}
