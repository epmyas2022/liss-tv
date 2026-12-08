const MANIFEST_HEALTH_TIMEOUT_MS = 4_000;
const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type StreamHealthChecker = (
  m3u8Url: string,
  referer: string,
) => Promise<boolean>;

export async function verifyHlsManifestHealth(
  m3u8Url: string,
  referer: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const headers: Record<string, string> = {
      "User-Agent": DESKTOP_USER_AGENT,
      ...(referer ? { Referer: referer } : {}),
    };
    const res = await fetchFn(m3u8Url, {
      headers,
      signal: AbortSignal.timeout(MANIFEST_HEALTH_TIMEOUT_MS),
    });
    if (!res.ok) return false;

    const body = await res.text();
    if (!body || body.includes("aviso.mp4")) return false;
    return body.includes("#EXTM3U") || body.includes("#EXT-X-");
  } catch {
    return false;
  }
}

export function formatM3u8ProxyUrl(
  rawUrl: string,
  hosterReferer: string,
  directSegments = false,
): string {
  const manifestParam = rawUrl.includes(".m3u8") ? "" : "&manifest=true";
  const directParam = directSegments ? "&directSegments=true" : "";
  return `/api/video/m3u8?url=${encodeURIComponent(rawUrl)}&referer=${encodeURIComponent(
    hosterReferer,
  )}${manifestParam}${directParam}`;
}
