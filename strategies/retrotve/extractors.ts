import { isDeadCdn } from "@/strategies/_shared/extractors/index";
import { RETROTVE_USER_AGENT, normalizeProtocolRelativeUrl } from "./client";

const EXTRACTOR_TIMEOUT_MS = 8_000;

export function parseSendvidMp4FromHtml(html: string): string | null {
  const sourceMatch = html.match(/<source[^>]+src=["']([^"']+\.mp4[^"']*)["']/i);
  if (sourceMatch?.[1]) {
    const candidate = normalizeProtocolRelativeUrl(sourceMatch[1]).replace(/&amp;/g, "&");
    if (!isDeadCdn(candidate)) return candidate;
  }

  const directMatch = html.match(/https?:\/\/[^"'\s]+\.sendvid\.com\/[^"'\s]+\.mp4[^"'\s]*/i);
  if (directMatch?.[0]) {
    const candidate = directMatch[0].replace(/&amp;/g, "&");
    if (!isDeadCdn(candidate)) return candidate;
  }

  return null;
}

export async function extractSendvidMp4(
  embedUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  const target = normalizeProtocolRelativeUrl(embedUrl);
  if (!/^https?:\/\//i.test(target) || isDeadCdn(target)) return null;

  try {
    const res = await fetchFn(target, {
      headers: {
        "User-Agent": RETROTVE_USER_AGENT,
        Referer: "https://retrotve.com/",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(EXTRACTOR_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return parseSendvidMp4FromHtml(await res.text());
  } catch (err) {
    console.warn(`[RetroTVE] Sendvid extraction failed for ${target}:`, err);
    return null;
  }
}
