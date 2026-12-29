import crypto from "node:crypto";
import dns from "node:dns/promises";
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

  const baseUrl = `${parsed.origin}${basePath}`.replace(/\/+$/, "");
  const manifestUrl = `${baseUrl}/manifest.json${parsed.search}`;

  return { manifestUrl, baseUrl };
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((segment) => Number.parseInt(segment, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6Hextets(rawIp: string): number[] | null {
  let ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1 or 64:ff9b::127.0.0.1) to two hex groups
  const lastColon = ip.lastIndexOf(":");
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes(".")) {
    const ipv4Part = ip.slice(lastColon + 1);
    const octets = ipv4Part.split(".").map((s) => Number.parseInt(s, 10));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = ip.split("::");
  if (halves.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(":");
    const nums: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      nums.push(Number.parseInt(g, 16));
    }
    return nums;
  };

  const left = parseGroups(halves[0]);
  const right = halves.length === 2 ? parseGroups(halves[1]) : [];
  if (!left || !right) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPrivateIpv6(rawIp: string): boolean {
  const hextets = expandIpv6Hextets(rawIp);
  if (!hextets) return true;

  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
  const allZeroPrefix6 = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0;
  // Unspecified ::, loopback ::1, and IPv4-compatible ::/96 (e.g. ::7f00:1)
  if (allZeroPrefix6) return true;
  // IPv4-mapped ::ffff:0:0/96
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    const ipv4 = `${h6 >> 8}.${h6 & 0xff}.${h7 >> 8}.${h7 & 0xff}`;
    return isPrivateIpv4(ipv4);
  }
  // NAT64 64:ff9b::/96 (well-known prefix)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return true;
  }
  // 6to4 2002::/16 (embeds IPv4 in h1:h2)
  if (h0 === 0x2002) return true;
  // Unique local fc00::/7
  if ((h0 & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((h0 & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((h0 & 0xff00) === 0xff00) return true;

  return false;
}

export function isPrivateIpAddress(rawIp: string): boolean {
  const clean = rawIp.trim().replace(/^\[|\]$/g, "");
  const ipKind = net.isIP(clean);
  if (ipKind === 4) return isPrivateIpv4(clean);
  if (ipKind === 6) return isPrivateIpv6(clean);
  return true;
}

function isBlockedHostname(rawHostname: string): boolean {
  const hostname = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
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

export type DnsLookupFn = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;

export function validatePublicAddonUrl(
  rawUrl: string,
  options: { allowHttp?: boolean } = {},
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

  const allowedProtocols = options.allowHttp ? ["https:", "http:"] : ["https:"];
  if (!allowedProtocols.includes(parsed.protocol)) {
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

export async function validatePublicAddonUrlWithDns(
  rawUrl: string,
  options: { lookupFn?: DnsLookupFn; allowHttp?: boolean } = {},
): Promise<{ ok: true; manifestUrl: string; baseUrl: string } | { ok: false; error: string }> {
  const basic = validatePublicAddonUrl(rawUrl, { allowHttp: options.allowHttp });
  if (!basic.ok) return basic;

  const hostname = new URL(rawUrl.trim()).hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  if (net.isIP(hostname) !== 0) {
    return basic;
  }

  const lookup: DnsLookupFn =
    options.lookupFn ??
    ((host: string) => dns.lookup(host, { all: true }));

  try {
    const records = await lookup(hostname);
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, error: "No se pudo resolver el dominio del addon." };
    }
    for (const record of records) {
      if (isPrivateIpAddress(record.address)) {
        return {
          ok: false,
          error: "El dominio del addon resuelve a una IP local o privada y fue bloqueado.",
        };
      }
    }
  } catch {
    return { ok: false, error: "No se pudo resolver el DNS del dominio del addon." };
  }

  return basic;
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

  const seenManifestUrls = new Set<string>();
  const effective: StremioAddonRecord[] = [];

  for (const addon of stored) {
    seenManifestUrls.add(addon.manifestUrl.toLowerCase());
    if (addon.enabled) {
      effective.push(addon);
    }
  }

  for (const envAddon of envAddons) {
    const key = envAddon.manifestUrl.toLowerCase();
    if (seenManifestUrls.has(key)) continue;
    seenManifestUrls.add(key);
    effective.push(envAddon);
  }

  return effective;
}
