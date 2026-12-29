"use server";

import { cookies } from "next/headers";
import { verifyPbToken } from "@/services/v1-auth.service";
import {
  addStremioAddonCore,
  listStremioAddonsCore,
  removeStremioAddonCore,
  toggleStremioAddonCore,
} from "@/services/stremio-addon.manager";
import type { StremioAddonRecord } from "@/services/stremio-addon.store";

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

async function isCurrentUserAuthenticated(): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    const rawCookie = cookieStore.get("pb_auth")?.value;
    const token = extractTokenFromCookieValue(rawCookie);
    if (!token) return false;
    return await verifyPbToken(token);
  } catch {
    return false;
  }
}

export async function listStremioAddonsAction(): Promise<StremioAddonRecord[]> {
  return listStremioAddonsCore({
    isAuthenticated: isCurrentUserAuthenticated,
  });
}

export async function addStremioAddonAction(
  manifestUrl: string,
): Promise<{ addon: StremioAddonRecord } | { error: string }> {
  return addStremioAddonCore(manifestUrl, {
    isAuthenticated: isCurrentUserAuthenticated,
  });
}

export async function toggleStremioAddonAction(
  id: string,
  enabled: boolean,
): Promise<{ ok: true } | { error: string }> {
  return toggleStremioAddonCore(id, enabled, {
    isAuthenticated: isCurrentUserAuthenticated,
  });
}

export async function removeStremioAddonAction(
  id: string,
): Promise<{ ok: true } | { error: string }> {
  return removeStremioAddonCore(id, {
    isAuthenticated: isCurrentUserAuthenticated,
  });
}
