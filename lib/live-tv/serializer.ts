import { normalizeGroupTitle, repairMojibake } from "@/lib/live-tv/encoding";
import type { RawM3uEntry } from "@/lib/live-tv/types";

function escapeAttrValue(value: string): string {
  return value.replace(/"/g, "'").replace(/\r?\n/g, " ").trim();
}

export function serializeM3u(entries: RawM3uEntry[]): string {
  const lines: string[] = ["#EXTM3U"];

  for (const entry of entries) {
    const attrs: string[] = [];

    if (entry.tvgId) {
      attrs.push(`tvg-id="${escapeAttrValue(entry.tvgId)}"`);
    }
    if (entry.tvgName) {
      attrs.push(`tvg-name="${escapeAttrValue(entry.tvgName)}"`);
    }
    if (entry.logo) {
      attrs.push(`tvg-logo="${escapeAttrValue(entry.logo)}"`);
    }
    attrs.push(`group-title="${escapeAttrValue(normalizeGroupTitle(entry.group))}"`);

    const attrPrefix = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
    const cleanName = repairMojibake(entry.name).replace(/\r?\n/g, " ").trim();
    lines.push(`#EXTINF:-1${attrPrefix},${cleanName}`);

    const emittedOpts = new Set<string>();
    for (const opt of entry.rawVlcOpts) {
      const trimmed = opt.trim();
      if (!trimmed || emittedOpts.has(trimmed)) continue;
      emittedOpts.add(trimmed);
      lines.push(`#EXTVLCOPT:${trimmed}`);
    }

    if (
      entry.headers.userAgent &&
      !entry.rawVlcOpts.some((o) => o.toLowerCase().startsWith("http-user-agent="))
    ) {
      lines.push(`#EXTVLCOPT:http-user-agent=${entry.headers.userAgent}`);
    }
    if (
      entry.headers.referer &&
      !entry.rawVlcOpts.some((o) => /^http-referr?er=/i.test(o))
    ) {
      lines.push(`#EXTVLCOPT:http-referrer=${entry.headers.referer}`);
    }
    if (
      entry.headers.origin &&
      !entry.rawVlcOpts.some((o) => o.toLowerCase().startsWith("http-origin="))
    ) {
      lines.push(`#EXTVLCOPT:http-origin=${entry.headers.origin}`);
    }

    lines.push(entry.url.trim());
  }

  return `${lines.join("\n")}\n`;
}
