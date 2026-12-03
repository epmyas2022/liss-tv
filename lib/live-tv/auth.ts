import type { NextRequest } from "next/server";
import { extractPbToken, verifyPbToken } from "@/services/v1-auth.service";

export function extractPocketBaseToken(
  cookieValue?: string,
  authHeader?: string | null,
): string | null {
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }

  if (!cookieValue) {
    return null;
  }

  const candidates: string[] = [cookieValue];
  try {
    const decoded = decodeURIComponent(cookieValue);
    if (decoded !== cookieValue) {
      candidates.push(decoded);
    }
  } catch {
    // Raw cookie value may contain literal '%' sequences; try raw JSON next
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === "object") {
        const token = (parsed as { token?: unknown }).token;
        if (typeof token === "string" && token.trim()) {
          return token.trim();
        }
      }
    } catch {
      // Try next candidate
    }
  }

  return null;
}

export async function verifyLiveSession(
  req: NextRequest,
  fetchFn?: typeof fetch,
): Promise<boolean> {
  const token = extractPbToken(req);
  if (!token) {
    return false;
  }

  return verifyPbToken(token, fetchFn ? { fetchFn } : undefined);
}
