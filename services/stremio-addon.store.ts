import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import Database, { type Database as DatabaseType } from "better-sqlite3";

const DB_PATH = path.join(process.cwd(), "data", "movies.db");

declare global {
  var __stremioAddonsDb: DatabaseType | undefined;
}

export interface StremioAddonRecord {
  id: string;
  name: string;
  description: string;
  manifestUrl: string;
  baseUrl: string;
  types: string[];
  enabled: boolean;
  source: "db" | "env";
  createdAt: number;
}

export interface StremioAddonStoreOptions {
  db?: DatabaseType;
  envUrls?: string;
}

interface RawAddonRow {
  id: string;
  name: string;
  description: string;
  manifest_url: string;
  base_url: string;
  types_json: string;
  enabled: number;
  created_at: number;
}

function ensureStremioAddonsSchema(db: DatabaseType): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS stremio_addons (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      manifest_url TEXT NOT NULL UNIQUE,
      base_url TEXT NOT NULL,
      types_json TEXT NOT NULL DEFAULT '["movie","series"]',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
  `);
}

function getDefaultDb(): DatabaseType {
  if (!global.__stremioAddonsDb) {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    ensureStremioAddonsSchema(db);
    global.__stremioAddonsDb = db;
  }
  return global.__stremioAddonsDb;
}

export function normalizeAddonUrls(rawUrl: string): {
  manifestUrl: string;
  baseUrl: string;
} {
  const trimmed = rawUrl.trim();
  const parsed = new URL(trimmed);
  parsed.hash = "";
  const cleanPathname = parsed.pathname.replace(/\/+$/, "");
  const isManifest = /\/manifest\.json$/i.test(cleanPathname);
  const basePath = isManifest
    ? cleanPathname.replace(/\/manifest\.json$/i, "")
    : cleanPathname;

  const baseUrlObj = new URL(parsed.origin);
  baseUrlObj.pathname = basePath || "/";
  baseUrlObj.search = parsed.search;

  const baseUrl = `${parsed.origin}${basePath}`.replace(/\/+$/, "");
  const manifestUrl = `${baseUrl}/manifest.json${parsed.search}`;

  return { manifestUrl, baseUrl };
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((segment) => Number.parseInt(segment, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "");
  if (ip === "::1" || ip === "::") return true;
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
  if (ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) {
    return true;
  }
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice("::ffff:".length);
    if (net.isIPv4(mapped)) return isPrivateIpv4(mapped);
    return true;
  }
  return false;
}

function isBlockedHostname(rawHostname: string): boolean {
  const hostname = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname) return true;
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".home.arpa")
  ) {
    return true;
  }
  const ipKind = net.isIP(hostname);
  if (ipKind === 4) return isPrivateIpv4(hostname);
  if (ipKind === 6) return isPrivateIpv6(hostname);
  if (!hostname.includes(".")) return true;
  return false;
}

export function validatePublicAddonUrl(
  rawUrl: string,
): { ok: true; manifestUrl: string; baseUrl: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: "Ingresa una URL de manifest.json válida." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "La URL del addon no tiene un formato válido." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Solo se permiten URLs públicas con HTTPS." };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: "La URL no debe contener credenciales embebidas." };
  }

  if (isBlockedHostname(parsed.hostname)) {
    return {
      ok: false,
      error: "No se permiten direcciones locales o privadas desde la interfaz. Usa STREMIO_ADDON_URLS en el servidor para addons locales.",
    };
  }

  const normalized = normalizeAddonUrls(trimmed);
  return { ok: true, ...normalized };
}

function mapRow(row: RawAddonRow): StremioAddonRecord {
  let types: string[] = ["movie", "series"];
  try {
    const parsed: unknown = JSON.parse(row.types_json);
    if (Array.isArray(parsed)) {
      types = parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
    }
  } catch {
    // keep default types
  }

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    manifestUrl: row.manifest_url,
    baseUrl: row.base_url,
    types,
    enabled: row.enabled === 1,
    source: "db",
    createdAt: row.created_at,
  };
}

export function listStoredStremioAddons(
  options: StremioAddonStoreOptions = {},
): StremioAddonRecord[] {
  const db = options.db ?? getDefaultDb();
  ensureStremioAddonsSchema(db);
  const rows = db
    .prepare(
      `SELECT id, name, description, manifest_url, base_url, types_json, enabled, created_at
       FROM stremio_addons
       ORDER BY created_at ASC`,
    )
    .all() as RawAddonRow[];
  return rows.map(mapRow);
}

export function upsertStremioAddon(
  record: Omit<StremioAddonRecord, "source" | "createdAt"> & { createdAt?: number },
  options: StremioAddonStoreOptions = {},
): StremioAddonRecord {
  const db = options.db ?? getDefaultDb();
  ensureStremioAddonsSchema(db);
  const createdAt = record.createdAt ?? Date.now();
  const types = record.types.length > 0 ? record.types : ["movie", "series"];

  db.prepare(
    `INSERT INTO stremio_addons (id, name, description, manifest_url, base_url, types_json, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       manifest_url = excluded.manifest_url,
       base_url = excluded.base_url,
       types_json = excluded.types_json,
       enabled = excluded.enabled`,
  ).run(
    record.id,
    record.name,
    record.description,
    record.manifestUrl,
    record.baseUrl,
    JSON.stringify(types),
    record.enabled ? 1 : 0,
    createdAt,
  );

  return {
    ...record,
    types,
    source: "db",
    createdAt,
  };
}

export function setStremioAddonEnabled(
  id: string,
  enabled: boolean,
  options: StremioAddonStoreOptions = {},
): boolean {
  const db = options.db ?? getDefaultDb();
  ensureStremioAddonsSchema(db);
  const res = db
    .prepare("UPDATE stremio_addons SET enabled = ? WHERE id = ?")
    .run(enabled ? 1 : 0, id);
  return res.changes > 0;
}

export function deleteStremioAddon(
  id: string,
  options: StremioAddonStoreOptions = {},
): boolean {
  const db = options.db ?? getDefaultDb();
  ensureStremioAddonsSchema(db);
  const res = db.prepare("DELETE FROM stremio_addons WHERE id = ?").run(id);
  return res.changes > 0;
}

function parseEnvStremioAddons(rawEnv: string | undefined): StremioAddonRecord[] {
  if (!rawEnv || !rawEnv.trim()) return [];
  const entries = rawEnv
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  const records: StremioAddonRecord[] = [];
  for (const rawUrl of entries) {
    try {
      const { manifestUrl, baseUrl } = normalizeAddonUrls(rawUrl);
      const parsed = new URL(baseUrl);
      const hash = crypto.createHash("sha256").update(baseUrl).digest("hex").slice(0, 8);
      records.push({
        id: `env-${parsed.hostname.replace(/[^a-z0-9-]/gi, "-")}-${hash}`,
        name: parsed.hostname,
        description: "Configurado en STREMIO_ADDON_URLS",
        manifestUrl,
        baseUrl,
        types: ["movie", "series"],
        enabled: true,
        source: "env",
        createdAt: 0,
      });
    } catch {
      // Skip malformed env entry
    }
  }
  return records;
}

export function getEffectiveStremioAddons(
  options: StremioAddonStoreOptions = {},
): StremioAddonRecord[] {
  const stored = listStoredStremioAddons(options);
  const envRaw =
    options.envUrls !== undefined ? options.envUrls : process.env.STREMIO_ADDON_URLS;
  const envAddons = parseEnvStremioAddons(envRaw);

  const seenBaseUrls = new Set<string>();
  const effective: StremioAddonRecord[] = [];

  for (const addon of stored) {
    seenBaseUrls.add(addon.baseUrl.toLowerCase());
    if (addon.enabled) {
      effective.push(addon);
    }
  }

  for (const envAddon of envAddons) {
    const key = envAddon.baseUrl.toLowerCase();
    if (seenBaseUrls.has(key)) continue;
    seenBaseUrls.add(key);
    effective.push(envAddon);
  }

  return effective;
}
