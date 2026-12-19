export const DEAD_CDNS: readonly string[] = [
  "radiantgroveproduction.cfd",
  "riverstonelearninghub.sbs",
];

export const DEGRADED_STREAM_HOSTS = ["acek-cdn.com", "tiktokcdn.com"] as const;

// Direct MPEG-TS CDNs (hls2/hls3) are preferred over disguised-image proxy endpoints (hls4).
// Degraded hosts (e.g. acek-cdn.com) are still deprioritized behind reliable URLs below.
const PRIORITIZED_HLS_KEYS: readonly string[] = ["hls", "hls2", "hls3", "hls1", "hls4"];

export function isDeadCdn(url: string): boolean {
  if (!url) return false;
  const normalized = url.toLowerCase();
  return DEAD_CDNS.some((domain) => normalized.includes(domain));
}

export function isDegradedStreamHost(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return DEGRADED_STREAM_HOSTS.some(
      (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
    );
  } catch {
    return false;
  }
}

export function orderResolvedStreamsByReliability<
  T extends { m3u8Url: string },
>(streams: readonly T[]): T[] {
  const reliable: T[] = [];
  const degraded: T[] = [];
  for (const stream of streams) {
    if (isDegradedStreamHost(stream.m3u8Url)) {
      degraded.push(stream);
    } else {
      reliable.push(stream);
    }
  }
  return [...reliable, ...degraded];
}

function encodeBaseN(num: number, radix: number): string {
  const prefix = num < radix ? "" : encodeBaseN(Math.floor(num / radix), radix);
  const remainder = num % radix;
  const digit =
    remainder > 35 ? String.fromCharCode(remainder + 29) : remainder.toString(36);
  return prefix + digit;
}

export function unpackDeanEdwards(packedCode: string): string | null {
  try {
    const trimmed = packedCode.trim();
    if (/^eval\s*\(\s*function\s*\(/.test(trimmed)) {
      const runnable = trimmed.replace(/^eval\s*\(/, "return (");
      const fn = new Function(runnable);
      const res: unknown = fn();
      if (typeof res === "string" && res.length > 0) {
        return res;
      }
    }
  } catch (err) {
    console.warn("[DeanEdwards] Function evaluation fallback triggered:", err);
  }

  const match = packedCode.match(
    /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*([a-zA-Z0-9_]+)\s*\)[\s\S]*?\}\s*\(\s*(['"])([\s\S]*?)\2\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\6\.split\(['"]\|['"]\)/,
  );
  if (!match) return null;

  let payload = match[3];
  const radix = parseInt(match[4], 10);
  let count = parseInt(match[5], 10);
  const dict = match[7].split("|");

  while (count--) {
    if (dict[count]) {
      const token = encodeBaseN(count, radix);
      payload = payload.replace(new RegExp(`\\b${token}\\b`, "g"), dict[count]);
    }
  }

  return payload;
}

function tryResolveCleanUrl(candidate: string, embedUrl: string): string | null {
  if (!candidate || isDeadCdn(candidate)) return null;
  try {
    const resolved = new URL(candidate, embedUrl).href;
    return isDeadCdn(resolved) ? null : resolved;
  } catch {
    return null;
  }
}

function prioritizeReliableCandidates(candidates: readonly string[]): string[] {
  const reliable: string[] = [];
  const degraded: string[] = [];
  const seen = new Set<string>();

  for (const url of candidates) {
    if (seen.has(url)) continue;
    seen.add(url);
    if (isDegradedStreamHost(url)) {
      degraded.push(url);
    } else {
      reliable.push(url);
    }
  }

  return [...reliable, ...degraded];
}

export function extractM3u8CandidatesFromUnpacked(
  unpacked: string,
  embedUrl: string,
): string[] {
  const linksMatch = unpacked.match(/var\s+links\s*=\s*(\{[\s\S]*?\});/);
  if (linksMatch) {
    try {
      const parseFn = new Function(`return ${linksMatch[1]}`);
      const links = parseFn() as Record<string, string>;
      const rawCandidates = [
        ...PRIORITIZED_HLS_KEYS.map((key) => links[key]).filter(Boolean),
        ...Object.values(links),
      ];
      const resolved: string[] = [];
      for (const candidate of rawCandidates) {
        const clean = tryResolveCleanUrl(candidate, embedUrl);
        if (clean) resolved.push(clean);
      }
      if (resolved.length > 0) {
        return prioritizeReliableCandidates(resolved);
      }
    } catch (err) {
      console.warn("[DeanEdwards] Failed to parse links object:", err);
    }
  }

  const fallbackCandidates: string[] = [];

  const sourcesMatch = unpacked.match(
    /sources\s*:\s*\[\s*\{\s*(?:file|source|src)\s*:\s*["']([^"']+)["']/,
  );
  if (sourcesMatch) {
    const resolved = tryResolveCleanUrl(sourcesMatch[1], embedUrl);
    if (resolved) fallbackCandidates.push(resolved);
  }

  const fileMatch = unpacked.match(
    /\b(?:file|source|src)\s*:\s*["']([^"']+(?:\.m3u8|\.txt|master\.|index\.)[^"']*)["']/i,
  );
  if (fileMatch) {
    const resolved = tryResolveCleanUrl(fileMatch[1], embedUrl);
    if (resolved) fallbackCandidates.push(resolved);
  }

  const directMatches = unpacked.matchAll(
    /(https?:\/\/[^"'\s]+(?:\.m3u8|\.txt|master\.|index\.)[^"'\s]*)/g,
  );
  for (const match of directMatches) {
    if (match[1] && !isDeadCdn(match[1])) {
      fallbackCandidates.push(match[1]);
    }
  }

  const relativeMatches = unpacked.matchAll(
    /["'](\/[^"'\s]+(?:\.m3u8|\.txt|master\.|index\.)[^"'\s]*)["']/g,
  );
  for (const match of relativeMatches) {
    const resolved = tryResolveCleanUrl(match[1], embedUrl);
    if (resolved) fallbackCandidates.push(resolved);
  }

  return prioritizeReliableCandidates(fallbackCandidates);
}

export function extractM3u8FromUnpacked(unpacked: string, embedUrl: string): string | null {
  return extractM3u8CandidatesFromUnpacked(unpacked, embedUrl)[0] ?? null;
}
