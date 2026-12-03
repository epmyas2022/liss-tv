import type { NextRequest } from "next/server";

const AUTH_TIMEOUT_MS = 5_000;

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

  try {
    const decoded = decodeURIComponent(cookieValue);
    const parsed: unknown = JSON.parse(decoded);
    if (parsed && typeof parsed === "object") {
      const token = (parsed as { token?: unknown }).token;
      if (typeof token === "string" && token.trim()) {
        return token.trim();
      }
    }
  } catch {
    return null;
  }

  return null;
}

export async function verifyLiveSession(
  req: NextRequest,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const cookieValue = req.cookies.get("pb_auth")?.value;
  const authHeader = req.headers.get("authorization");
  const token = extractPocketBaseToken(cookieValue, authHeader);
  if (!token) {
    return false;
  }

  const pbUrl =
    process.env.NEXT_PUBLIC_POCKETBASE_URL || "http://127.0.0.1:8090";

  try {
    const res = await fetchFn(`${pbUrl}/api/collections/users/auth-refresh`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}
