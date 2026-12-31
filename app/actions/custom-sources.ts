"use server";

import { cookies } from "next/headers";
import type { MediaType } from "@/types/movie";
import {
  addCustomSourceForManager,
  canManageCustomSources,
  dismissPendingReviewForManager,
  getCustomSourceEpisodeCountsForManager,
  getTmdbTargetForCustomSourcesManager,
  listAllCustomSourcesForManager,
  listCustomSourcesForManager,
  listPendingReviewsForManager,
  previewCustomSourceForManager,
  removeCustomSourceForManager,
  reportPlaybackFailureForUser,
  searchOkRuForManager,
  searchTmdbForCustomSourcesManager,
  type AddCustomSourceManagerInput,
  type ReportPlaybackFailureInput,
  type TmdbAdminSearchItem,
  type TmdbAdminTargetDetail,
} from "@/services/custom-source.manager";
import type { CustomSourcePreview } from "@/services/custom-source.service";
import type {
  CustomSourceRecord,
  CustomSourceTarget,
  ListAllCustomSourcesFilters,
} from "@/services/custom-source.store";
import type {
  SearchOkRuInput,
  SearchOkRuResult,
} from "@/services/okru-search.service";
import type {
  ListPendingReviewsFilters,
  PendingReviewRecord,
} from "@/services/pending-review.store";

function extractTokenFromCookieValue(rawValue: string | undefined): string | null {
  if (!rawValue || !rawValue.trim()) return null;
  const candidates = [rawValue];
  try {
    const decoded = decodeURIComponent(rawValue);
    if (decoded !== rawValue) candidates.push(decoded);
  } catch {
    // Ignore malformed URI encoding
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as { token?: unknown };
      if (typeof parsed?.token === "string" && parsed.token.trim()) {
        return parsed.token.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

async function readCurrentPbToken(): Promise<string | null> {
  try {
    const cookieStore = await cookies();
    const rawCookie = cookieStore.get("pb_auth")?.value;
    return extractTokenFromCookieValue(rawCookie);
  } catch {
    return null;
  }
}

export async function canManageCustomSourcesAction(): Promise<{
  allowed: boolean;
}> {
  const token = await readCurrentPbToken();
  const result = await canManageCustomSources(token);
  return { allowed: result.allowed };
}

export async function listCustomSourcesAction(
  target: CustomSourceTarget,
): Promise<{ sources: CustomSourceRecord[] } | { error: string }> {
  const token = await readCurrentPbToken();
  return listCustomSourcesForManager(token, target);
}

export async function listAllCustomSourcesAction(
  filters: ListAllCustomSourcesFilters = {},
): Promise<{ sources: CustomSourceRecord[] } | { error: string }> {
  const token = await readCurrentPbToken();
  return listAllCustomSourcesForManager(token, filters);
}

export async function getCustomSourceEpisodeCountsAction(
  tmdbId: number,
): Promise<{ counts: Record<string, number> } | { error: string }> {
  const token = await readCurrentPbToken();
  return getCustomSourceEpisodeCountsForManager(token, tmdbId);
}

export async function previewCustomSourceAction(
  rawInput: string,
): Promise<{ preview: CustomSourcePreview } | { error: string }> {
  const token = await readCurrentPbToken();
  return previewCustomSourceForManager(token, rawInput);
}

export async function addCustomSourceAction(
  input: AddCustomSourceManagerInput,
): Promise<{ source: CustomSourceRecord } | { error: string }> {
  const token = await readCurrentPbToken();
  return addCustomSourceForManager(token, input);
}

export async function removeCustomSourceAction(
  id: string,
): Promise<{ deleted: boolean } | { error: string }> {
  const token = await readCurrentPbToken();
  return removeCustomSourceForManager(token, id);
}

export async function searchOkRuSuggestionsAction(
  input: SearchOkRuInput,
): Promise<SearchOkRuResult | { error: string }> {
  const token = await readCurrentPbToken();
  return searchOkRuForManager(token, input);
}

export async function searchTmdbForCustomSourcesAction(
  query: string,
): Promise<{ items: TmdbAdminSearchItem[] } | { error: string }> {
  const token = await readCurrentPbToken();
  return searchTmdbForCustomSourcesManager(token, query);
}

export async function getTmdbTargetForCustomSourcesAction(
  mediaType: MediaType,
  tmdbId: number,
): Promise<{ target: TmdbAdminTargetDetail } | { error: string }> {
  const token = await readCurrentPbToken();
  return getTmdbTargetForCustomSourcesManager(token, mediaType, tmdbId);
}

export async function listPendingReviewsAction(
  filters: ListPendingReviewsFilters = {},
): Promise<{ items: PendingReviewRecord[] } | { error: string }> {
  const token = await readCurrentPbToken();
  return listPendingReviewsForManager(token, filters);
}

export async function dismissPendingReviewAction(
  id: string,
): Promise<{ dismissed: boolean } | { error: string }> {
  const token = await readCurrentPbToken();
  return dismissPendingReviewForManager(token, id);
}

export async function reportPlaybackFailureAction(
  input: ReportPlaybackFailureInput,
): Promise<{ recorded: boolean }> {
  const token = await readCurrentPbToken();
  return reportPlaybackFailureForUser(token, input);
}
