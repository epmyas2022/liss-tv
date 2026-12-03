import type { PlaylistConfigEntry } from "@/lib/live-tv/types";

const LABEL_PATTERN = /^[\p{L}\p{N} _-]+$/u;
const SAFE_ENTRY_SPLIT_PATTERN =
  /[;\r\n]+|,(?=\s*(?:https?:\/\/|\.?\/|[\p{L}\p{N} _-]+=))/u;
const DEFAULT_SINGLE_NAME = "Principal";

function slugifyId(name: string, fallbackIndex: number): string {
  const slug = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || `lista-${fallbackIndex + 1}`;
}

function makeUniqueId(baseId: string, usedIds: Set<string>): string {
  if (!usedIds.has(baseId)) {
    usedIds.add(baseId);
    return baseId;
  }
  let suffix = 2;
  while (usedIds.has(`${baseId}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${baseId}-${suffix}`;
  usedIds.add(unique);
  return unique;
}

function parseJsonArray(trimmed: string): PlaylistConfigEntry[] | null {
  if (!trimmed.startsWith("[")) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed)) {
    return null;
  }

  const usedIds = new Set<string>();
  const entries: PlaylistConfigEntry[] = [];

  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i];
    if (typeof item === "string") {
      const source = item.trim();
      if (!source) continue;
      const name = parsed.length === 1 ? DEFAULT_SINGLE_NAME : `Lista ${i + 1}`;
      const id = makeUniqueId(slugifyId(name, i), usedIds);
      entries.push({ id, name, source });
      continue;
    }

    if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      const source = typeof record.source === "string" ? record.source.trim() : "";
      if (!source) continue;
      const name =
        typeof record.name === "string" && record.name.trim()
          ? record.name.trim()
          : parsed.length === 1
            ? DEFAULT_SINGLE_NAME
            : `Lista ${i + 1}`;
      const rawId =
        typeof record.id === "string" && record.id.trim()
          ? record.id.trim()
          : slugifyId(name, i);
      entries.push({
        id: makeUniqueId(rawId, usedIds),
        name,
        source,
      });
    }
  }

  return entries;
}

function splitNamedEntry(rawEntry: string, index: number, total: number): { name: string; source: string } {
  const eqIdx = rawEntry.indexOf("=");
  if (eqIdx > 0) {
    const candidateName = rawEntry.slice(0, eqIdx).trim();
    const candidateSource = rawEntry.slice(eqIdx + 1).trim();
    if (
      candidateName &&
      candidateSource &&
      !candidateName.includes("://") &&
      LABEL_PATTERN.test(candidateName)
    ) {
      return { name: candidateName, source: candidateSource };
    }
  }

  return {
    name: total === 1 ? DEFAULT_SINGLE_NAME : `Lista ${index + 1}`,
    source: rawEntry.trim(),
  };
}

export function parseLivePlaylistsEnv(rawValue?: string): PlaylistConfigEntry[] {
  if (!rawValue) {
    return [];
  }

  const trimmed = rawValue.trim();
  if (!trimmed) {
    return [];
  }

  const jsonEntries = parseJsonArray(trimmed);
  if (jsonEntries !== null) {
    return jsonEntries;
  }

  const rawParts = trimmed
    .split(SAFE_ENTRY_SPLIT_PATTERN)
    .map((part) => part.trim())
    .filter(Boolean);

  const usedIds = new Set<string>();
  const entries: PlaylistConfigEntry[] = [];

  for (let i = 0; i < rawParts.length; i += 1) {
    const { name, source } = splitNamedEntry(rawParts[i], i, rawParts.length);
    if (!source) continue;
    entries.push({
      id: makeUniqueId(slugifyId(name, i), usedIds),
      name,
      source,
    });
  }

  return entries;
}
