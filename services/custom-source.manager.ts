import type { Database as DatabaseType } from "better-sqlite3";
import type { MediaType } from "@/types/movie";
import { resolvePocketBaseUrl } from "@/services/v1-auth.service";
import {
  deleteCustomSource,
  listCustomSources,
  upsertCustomSource,
  type CustomSourceRecord,
  type CustomSourceTarget,
} from "./custom-source.store";
import {
  CustomSourceError,
  validateAndProbeCustomSource,
  type ValidatedCustomSource,
} from "./custom-source.service";
import {
  searchOkRuSuggestions,
  type SearchOkRuInput,
  type SearchOkRuResult,
} from "./okru-search.service";

const PB_SESSION_TIMEOUT_MS = 10_000;
const DEFAULT_LANGUAGE = "Latino";
const MAX_LABEL_LENGTH = 80;
const MAX_LANGUAGE_LENGTH = 32;

const UNAUTHORIZED_ERROR =
  "Debes iniciar sesión con permisos para administrar fuentes personalizadas.";

export interface VerifiedPbSession {
  valid: boolean;
  email?: string;
}

export interface CustomSourceManagerDeps {
  verifySession?: (token: string) => Promise<VerifiedPbSession>;
  fetchFn?: typeof fetch;
  pbUrl?: string;
  adminEmailsEnv?: string;
  db?: DatabaseType;
  validateAndProbe?: (rawInput: string) => Promise<ValidatedCustomSource>;
  searchOkRu?: (input: SearchOkRuInput) => Promise<SearchOkRuResult>;
}

export interface AddCustomSourceManagerInput {
  mediaType: MediaType;
  tmdbId: number;
  season?: number;
  episode?: number;
  rawInput: string;
  language?: string;
  label?: string;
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
): Promise<{ allowed: boolean; email?: string }> {
  if (!token || !token.trim()) {
    return { allowed: false };
  }

  const verifier =
    deps.verifySession ?? ((t: string) => defaultVerifyPbSession(t, deps));
  const session = await verifier(token.trim());
  if (!session.valid) {
    return { allowed: false };
  }

  const allowed = isCustomSourceAdminEmail(session.email, deps.adminEmailsEnv);
  if (!allowed) {
    return { allowed: false };
  }

  return {
    allowed: true,
    ...(session.email ? { email: session.email } : {}),
  };
}

function validateTarget(target: CustomSourceTarget): string | null {
  if (target.mediaType !== "movie" && target.mediaType !== "serie") {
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
    mediaType: input.mediaType,
    tmdbId: input.tmdbId,
    season: input.season,
    episode: input.episode,
  });
  if (targetError) {
    return { error: targetError };
  }

  if (!input.rawInput || !input.rawInput.trim()) {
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
    (input.language?.trim() || DEFAULT_LANGUAGE).slice(0, MAX_LANGUAGE_LENGTH);
  const customLabel = input.label?.trim().slice(0, MAX_LABEL_LENGTH);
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
      createdBy: access.email ?? "",
    },
    { db: deps.db },
  );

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

  const trimmedId = id.trim();
  if (!trimmedId) {
    return { error: "Identificador de fuente inválido." };
  }

  const deleted = deleteCustomSource(trimmedId, { db: deps.db });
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

  const searchFn = deps.searchOkRu ?? searchOkRuSuggestions;
  return searchFn(input);
}
