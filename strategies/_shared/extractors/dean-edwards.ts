export const DEAD_CDNS: readonly string[] = [
  "radiantgroveproduction.cfd",
  "riverstonelearninghub.sbs",
];

const PRIORITIZED_HLS_KEYS: readonly string[] = ["hls", "hls4", "hls2", "hls1", "hls3"];

export function isDeadCdn(url: string): boolean {
  if (!url) return false;
  const normalized = url.toLowerCase();
  return DEAD_CDNS.some((domain) => normalized.includes(domain));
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

export function extractM3u8FromUnpacked(unpacked: string, embedUrl: string): string | null {
  const linksMatch = unpacked.match(/var\s+links\s*=\s*(\{[\s\S]*?\});/);
  if (linksMatch) {
    try {
      const parseFn = new Function(`return ${linksMatch[1]}`);
      const links = parseFn() as Record<string, string>;
      const candidates = [
        ...PRIORITIZED_HLS_KEYS.map((key) => links[key]).filter(Boolean),
        ...Object.values(links),
      ];
      for (const candidate of candidates) {
        const resolved = tryResolveCleanUrl(candidate, embedUrl);
        if (resolved) return resolved;
      }
    } catch (err) {
      console.warn("[DeanEdwards] Failed to parse links object:", err);
    }
  }

  const sourcesMatch = unpacked.match(
    /sources\s*:\s*\[\s*\{\s*(?:file|source|src)\s*:\s*["']([^"']+)["']/,
  );
  if (sourcesMatch) {
    const resolved = tryResolveCleanUrl(sourcesMatch[1], embedUrl);
    if (resolved) return resolved;
  }

  const fileMatch = unpacked.match(
    /\b(?:file|source|src)\s*:\s*["']([^"']+(?:\.m3u8|\.txt|master\.|index\.)[^"']*)["']/i,
  );
  if (fileMatch) {
    const resolved = tryResolveCleanUrl(fileMatch[1], embedUrl);
    if (resolved) return resolved;
  }

  const directMatches = unpacked.matchAll(
    /(https?:\/\/[^"'\s]+(?:\.m3u8|\.txt|master\.|index\.)[^"'\s]*)/g,
  );
  for (const match of directMatches) {
    if (match[1] && !isDeadCdn(match[1])) {
      return match[1];
    }
  }

  const relativeMatches = unpacked.matchAll(
    /["'](\/[^"'\s]+(?:\.m3u8|\.txt|master\.|index\.)[^"'\s]*)["']/g,
  );
  for (const match of relativeMatches) {
    const resolved = tryResolveCleanUrl(match[1], embedUrl);
    if (resolved) return resolved;
  }

  return null;
}
