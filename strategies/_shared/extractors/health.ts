const MANIFEST_HEALTH_TIMEOUT_MS = 8_000;
const DEFAULT_RETRY_DELAY_MS = 300;
const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export type StreamHealthStatus = "healthy" | "transient_failure" | "dead";

export interface StreamHealthResult {
  status: StreamHealthStatus;
  effectiveReferer?: string;
  reason?: string;
}

export interface StreamHealthCheckOptions {
  timeoutMs?: number;
  retryDelayMs?: number;
  allowRefererFallback?: boolean;
}

export type StreamHealthChecker = (
  m3u8Url: string,
  referer: string,
) => Promise<boolean>;

export type DetailedStreamHealthChecker = (
  m3u8Url: string,
  referer: string,
) => Promise<StreamHealthResult>;

function resolveStreamOrigin(m3u8Url: string): string | undefined {
  try {
    return `${new URL(m3u8Url).origin}/`;
  } catch {
    return undefined;
  }
}

function buildRefererFallbacks(m3u8Url: string, primaryReferer: string): string[] {
  const streamOrigin = resolveStreamOrigin(m3u8Url);
  if (streamOrigin && streamOrigin !== primaryReferer) {
    return [streamOrigin];
  }
  return [];
}

function isTransientHttpStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function probeManifestOnce(
  m3u8Url: string,
  referer: string | undefined,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<StreamHealthResult & { httpStatus?: number }> {
  try {
    const headers: Record<string, string> = {
      "User-Agent": DESKTOP_USER_AGENT,
      ...(referer ? { Referer: referer } : {}),
    };
    const res = await fetchFn(m3u8Url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.ok) {
      const body = await res.text();
      if (!body || body.includes("aviso.mp4")) {
        return { status: "dead", reason: "aviso-or-empty", httpStatus: res.status };
      }
      if (body.includes("#EXTM3U") || body.includes("#EXT-X-")) {
        return {
          status: "healthy",
          effectiveReferer: referer ?? "",
          httpStatus: res.status,
        };
      }
      return { status: "dead", reason: "non-hls-body", httpStatus: res.status };
    }

    if (isTransientHttpStatus(res.status)) {
      return {
        status: "transient_failure",
        reason: `http-${res.status}`,
        httpStatus: res.status,
      };
    }

    return {
      status: "dead",
      reason: `http-${res.status}`,
      httpStatus: res.status,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.name || "network-error" : "network-error";
    return { status: "transient_failure", reason };
  }
}

export async function checkHlsManifestHealth(
  m3u8Url: string,
  referer: string,
  fetchFn: typeof fetch = fetch,
  options: StreamHealthCheckOptions = {},
): Promise<StreamHealthResult> {
  const timeoutMs = options.timeoutMs ?? MANIFEST_HEALTH_TIMEOUT_MS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const allowRefererFallback = options.allowRefererFallback ?? true;
  const primaryReferer = referer || undefined;

  let result = await probeManifestOnce(m3u8Url, primaryReferer, fetchFn, timeoutMs);
  if (result.status === "healthy") {
    return { status: "healthy", effectiveReferer: result.effectiveReferer };
  }

  if (result.status === "transient_failure") {
    await sleep(retryDelayMs);
    result = await probeManifestOnce(m3u8Url, primaryReferer, fetchFn, timeoutMs);
    if (result.status === "healthy") {
      return { status: "healthy", effectiveReferer: result.effectiveReferer };
    }
  }

  if (result.httpStatus === 403 && allowRefererFallback) {
    let sawTransient = false;
    let lastTransientReason: string | undefined;
    for (const fallbackReferer of buildRefererFallbacks(m3u8Url, referer)) {
      let alt = await probeManifestOnce(m3u8Url, fallbackReferer, fetchFn, timeoutMs);
      if (alt.status === "transient_failure") {
        await sleep(retryDelayMs);
        alt = await probeManifestOnce(m3u8Url, fallbackReferer, fetchFn, timeoutMs);
      }
      if (alt.status === "healthy") {
        return { status: "healthy", effectiveReferer: alt.effectiveReferer };
      }
      if (alt.status === "transient_failure") {
        sawTransient = true;
        lastTransientReason = alt.reason;
      }
    }
    if (sawTransient) {
      return { status: "transient_failure", reason: lastTransientReason };
    }
    return { status: "dead", reason: "http-403" };
  }

  return { status: result.status, reason: result.reason };
}

export async function verifyHlsManifestHealth(
  m3u8Url: string,
  referer: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const result = await checkHlsManifestHealth(m3u8Url, referer, fetchFn, {
    allowRefererFallback: false,
  });
  return result.status === "healthy";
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
