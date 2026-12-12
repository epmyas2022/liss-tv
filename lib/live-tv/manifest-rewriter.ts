import { LIVE_STREAM_BASE_PATH } from "@/lib/live-tv/catalog.service";
import { sealLiveToken } from "@/lib/live-tv/token";
import type { LiveStreamHeaders } from "@/lib/live-tv/types";
import { isManifestUri, resolveUrl } from "@/utils/m3u8";

export interface RewriteLiveManifestOptions {
  headers?: LiveStreamHeaders;
  secret?: string;
  basePath?: string;
  dynamicSourceId?: string;
}

function buildOpaqueProxyUri(
  targetUri: string,
  manifestUrl: string,
  options: RewriteLiveManifestOptions,
  forceKind?: "manifest" | "segment",
): string {
  const absolute = resolveUrl(targetUri, manifestUrl);
  const kind = forceKind ?? (isManifestUri(absolute) ? "manifest" : "segment");
  const token = sealLiveToken(
    {
      url: absolute,
      headers: options.headers,
      ...(options.dynamicSourceId ? { dynamicSourceId: options.dynamicSourceId } : {}),
    },
    { secret: options.secret },
  );
  const basePath = options.basePath ?? LIVE_STREAM_BASE_PATH;
  return `${basePath}?t=${encodeURIComponent(token)}&kind=${kind}`;
}

const FLUSSONIC_MUXED_VARIANT_PATTERN = /(?:^|\/)tracks-v\d+a\d+\//i;
const AUDIO_MEDIA_TAG_PATTERN = /^#EXT-X-MEDIA:.*TYPE=AUDIO/i;
const STREAM_INF_AUDIO_ATTR_PATTERN = /,?AUDIO="[^"]*"/gi;

function shouldStripRedundantAudioMedia(lines: string[]): boolean {
  let hasAudioMedia = false;
  let variantCount = 0;
  let muxedVariantCount = 0;
  let expectVariantUri = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (AUDIO_MEDIA_TAG_PATTERN.test(trimmed)) {
      hasAudioMedia = true;
      continue;
    }
    if (trimmed.startsWith("#EXT-X-STREAM-INF")) {
      expectVariantUri = true;
      continue;
    }
    if (expectVariantUri && !trimmed.startsWith("#")) {
      expectVariantUri = false;
      variantCount += 1;
      if (FLUSSONIC_MUXED_VARIANT_PATTERN.test(trimmed)) {
        muxedVariantCount += 1;
      }
    }
  }

  return hasAudioMedia && variantCount > 0 && variantCount === muxedVariantCount;
}

export function rewriteLiveManifest(
  body: string,
  manifestUrl: string,
  options: RewriteLiveManifestOptions = {},
): string {
  const lines = body.split(/\r?\n/);
  const stripRedundantAudio = shouldStripRedundantAudioMedia(lines);
  let nextLineIsVariantManifest = false;

  const rewrittenLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      rewrittenLines.push(line);
      continue;
    }

    if (stripRedundantAudio && AUDIO_MEDIA_TAG_PATTERN.test(trimmed)) {
      continue;
    }

    if (trimmed.startsWith("#EXT-X-STREAM-INF")) {
      nextLineIsVariantManifest = true;
      const cleanedLine = stripRedundantAudio
        ? line
            .replace(STREAM_INF_AUDIO_ATTR_PATTERN, "")
            .replace("#EXT-X-STREAM-INF:,", "#EXT-X-STREAM-INF:")
        : line;
      rewrittenLines.push(cleanedLine);
      continue;
    }

    if (trimmed.startsWith("#") && trimmed.includes("URI=")) {
      const isKeyOrMap =
        trimmed.startsWith("#EXT-X-KEY") || trimmed.startsWith("#EXT-X-MAP");
      const isSubManifestTag =
        trimmed.startsWith("#EXT-X-MEDIA") ||
        trimmed.startsWith("#EXT-X-I-FRAME-STREAM-INF");
      const forcedKind = isKeyOrMap
        ? "segment"
        : isSubManifestTag
          ? "manifest"
          : undefined;
      rewrittenLines.push(
        line.replace(/URI="([^"]+)"/gi, (_match, uri: string) => {
          const proxied = buildOpaqueProxyUri(
            uri,
            manifestUrl,
            options,
            forcedKind,
          );
          return `URI="${proxied}"`;
        }),
      );
      continue;
    }

    if (!trimmed.startsWith("#")) {
      const forcedKind = nextLineIsVariantManifest ? "manifest" : undefined;
      nextLineIsVariantManifest = false;
      rewrittenLines.push(buildOpaqueProxyUri(trimmed, manifestUrl, options, forcedKind));
      continue;
    }

    rewrittenLines.push(line);
  }

  return rewrittenLines.join("\n");
}
