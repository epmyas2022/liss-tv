import { normalizeGroupTitle, repairMojibake } from "@/lib/live-tv/encoding";
import type { LiveStreamHeaders, RawM3uEntry } from "@/lib/live-tv/types";

const HTTP_URL_PATTERN = /^https?:\/\/\S+$/i;
const ATTRIBUTE_PATTERN = /([A-Za-z0-9_-]+)="([^"]*)"/g;

interface PendingMetadata {
  name: string;
  group?: string;
  logo?: string;
  tvgId?: string;
  tvgName?: string;
  headers: LiveStreamHeaders;
  rawExtinfAttributes: Record<string, string>;
  rawVlcOpts: string[];
}

function createEmptyPending(): PendingMetadata {
  return {
    name: "",
    headers: {},
    rawExtinfAttributes: {},
    rawVlcOpts: [],
  };
}

function findUnquotedCommaIndex(extinfPayload: string): number {
  let inQuotes = false;
  for (let i = 0; i < extinfPayload.length; i += 1) {
    const ch = extinfPayload[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      return i;
    }
  }
  return -1;
}

function isValidHttpUrl(value: string | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (!HTTP_URL_PATTERN.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function applyExtinfLine(line: string, pending: PendingMetadata): void {
  const payload = line.slice("#EXTINF:".length);
  const commaIdx = findUnquotedCommaIndex(payload);
  const metaPart = commaIdx >= 0 ? payload.slice(0, commaIdx) : payload;
  const titlePart = commaIdx >= 0 ? payload.slice(commaIdx + 1).trim() : "";

  const attrs: Record<string, string> = {};
  ATTRIBUTE_PATTERN.lastIndex = 0;
  let match = ATTRIBUTE_PATTERN.exec(metaPart);
  while (match !== null) {
    const key = match[1].toLowerCase();
    const val = repairMojibake(match[2]).trim();
    attrs[key] = val;
    match = ATTRIBUTE_PATTERN.exec(metaPart);
  }

  pending.rawExtinfAttributes = attrs;
  pending.name = repairMojibake(titlePart || attrs["tvg-name"] || "").trim();

  if (attrs["group-title"]) {
    pending.group = attrs["group-title"];
  }
  if (isValidHttpUrl(attrs["tvg-logo"])) {
    pending.logo = attrs["tvg-logo"].trim();
  }
  if (attrs["tvg-id"]) {
    pending.tvgId = attrs["tvg-id"];
  }
  if (attrs["tvg-name"]) {
    pending.tvgName = attrs["tvg-name"];
  }
}

function applyVlcOptLine(line: string, pending: PendingMetadata): void {
  const opt = line.slice("#EXTVLCOPT:".length).trim();
  if (!opt) return;

  pending.rawVlcOpts.push(opt);

  const eqIdx = opt.indexOf("=");
  if (eqIdx <= 0) return;

  const key = opt.slice(0, eqIdx).trim().toLowerCase();
  const value = opt.slice(eqIdx + 1).trim();
  if (!value) return;

  if (key === "http-user-agent") {
    pending.headers.userAgent = value;
  } else if (key === "http-referrer" || key === "http-referer") {
    pending.headers.referer = value;
  } else if (key === "http-origin") {
    pending.headers.origin = value;
  }
}

function deriveFallbackName(streamUrl: string): string {
  try {
    const parsed = new URL(streamUrl);
    const segment = parsed.pathname.split("/").filter(Boolean).pop();
    return segment ? segment.replace(/\.[^.]+$/, "") : parsed.hostname;
  } catch {
    return "Canal";
  }
}

export function parseM3u(content: string): RawM3uEntry[] {
  const sanitized = content.replace(/^\uFEFF/, "");
  const lines = sanitized.split(/\r?\n/);

  const entries: RawM3uEntry[] = [];
  const seenUrls = new Set<string>();
  let pending = createEmptyPending();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("#EXTINF:")) {
      pending = createEmptyPending();
      applyExtinfLine(line, pending);
      continue;
    }

    if (line.startsWith("#EXTGRP:")) {
      const extGrp = line.slice("#EXTGRP:".length).trim();
      if (!pending.group && extGrp) {
        pending.group = extGrp;
      }
      continue;
    }

    if (line.startsWith("#EXTVLCOPT:")) {
      applyVlcOptLine(line, pending);
      continue;
    }

    if (line.startsWith("#")) {
      continue;
    }

    const url = line;
    const current = pending;
    pending = createEmptyPending();

    if (!isValidHttpUrl(url) || seenUrls.has(url)) {
      continue;
    }

    seenUrls.add(url);

    const entry: RawM3uEntry = {
      name: current.name || deriveFallbackName(url),
      url,
      group: normalizeGroupTitle(current.group),
      headers: current.headers,
      rawExtinfAttributes: current.rawExtinfAttributes,
      rawVlcOpts: current.rawVlcOpts,
    };

    if (current.logo) {
      entry.logo = current.logo;
    }
    if (current.tvgId) {
      entry.tvgId = current.tvgId;
    }
    if (current.tvgName) {
      entry.tvgName = current.tvgName;
    }

    entries.push(entry);
  }

  return entries;
}
