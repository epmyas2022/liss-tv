"use server";

import { cookies } from "next/headers";
import {
  addCustomSourceForManager,
  canManageCustomSources,
  listCustomSourcesForManager,
  removeCustomSourceForManager,
  searchOkRuForManager,
  type AddCustomSourceManagerInput,
} from "@/services/custom-source.manager";
import type {
  CustomSourceRecord,
  CustomSourceTarget,
} from "@/services/custom-source.store";
import type {
  SearchOkRuInput,
  SearchOkRuResult,
} from "@/services/okru-search.service";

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
