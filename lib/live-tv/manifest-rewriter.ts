import { LIVE_STREAM_BASE_PATH } from "@/lib/live-tv/catalog.service";
import { sealLiveToken } from "@/lib/live-tv/token";
import type { LiveStreamHeaders } from "@/lib/live-tv/types";
import { isManifestUri, resolveUrl } from "@/utils/m3u8";

export interface RewriteLiveManifestOptions {
  headers?: LiveStreamHeaders;
  secret?: string;
  basePath?: string;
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
    { url: absolute, headers: options.headers },
    { secret: options.secret },
  );
  const basePath = options.basePath ?? LIVE_STREAM_BASE_PATH;
  return `${basePath}?t=${encodeURIComponent(token)}&kind=${kind}`;
}

export function rewriteLiveManifest(
  body: string,
  manifestUrl: string,
  options: RewriteLiveManifestOptions = {},
): string {
  const lines = body.split(/\r?\n/);
  let nextLineIsVariantManifest = false;

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return line;
      }

      if (trimmed.startsWith("#EXT-X-STREAM-INF")) {
        nextLineIsVariantManifest = true;
        return line;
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
        return line.replace(/URI="([^"]+)"/gi, (_match, uri: string) => {
          const proxied = buildOpaqueProxyUri(
            uri,
            manifestUrl,
            options,
            forcedKind,
          );
          return `URI="${proxied}"`;
        });
      }

      if (!trimmed.startsWith("#")) {
        const forcedKind = nextLineIsVariantManifest ? "manifest" : undefined;
        nextLineIsVariantManifest = false;
        return buildOpaqueProxyUri(trimmed, manifestUrl, options, forcedKind);
      }

      return line;
    })
    .join("\n");
}
