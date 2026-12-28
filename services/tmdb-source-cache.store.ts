import Database, { type Database as DatabaseType } from "better-sqlite3";
import fs from "fs";
import path from "path";
import type { MatchConfidence, MatchReason } from "./cross-provider.service";

const DB_PATH = path.join(process.cwd(), "data", "movies.db");
const POSITIVE_TTL_MS = 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 15 * 60 * 1000;

declare global {
  var __tmdbSourceCacheDb: DatabaseType | undefined;
}

export interface CachedTmdbSourceRecord {
  provider: string;
  providerName: string;
  link: string;
  title: string;
  year: string | null;
  image: string | null;
  confidence: MatchConfidence;
  matchReason: MatchReason;
  score: number;
  context: Record<string, unknown> | null;
}

function ensureTmdbCacheSchema(db: DatabaseType): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tmdb_source_matches (
      canonical_key TEXT NOT NULL,
      payload TEXT NOT NULL,
      is_empty INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (canonical_key)
    );
  `);
}

function getDefaultDb(): DatabaseType {
  if (!global.__tmdbSourceCacheDb) {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    ensureTmdbCacheSchema(db);
    global.__tmdbSourceCacheDb = db;
  }
  return global.__tmdbSourceCacheDb;
}

export function getCachedTmdbSources(
  canonicalKey: string,
  options: { db?: DatabaseType; now?: number } = {},
): CachedTmdbSourceRecord[] | null {
  const db = options.db ?? getDefaultDb();
  ensureTmdbCacheSchema(db);
  const now = options.now ?? Date.now();

  const row = db
    .prepare(
      "SELECT payload, is_empty, updated_at FROM tmdb_source_matches WHERE canonical_key = ?",
    )
    .get(canonicalKey) as
    | { payload: string; is_empty: number; updated_at: number }
    | undefined;

  if (!row) return null;

  const ttl = row.is_empty ? NEGATIVE_TTL_MS : POSITIVE_TTL_MS;
  if (now - row.updated_at > ttl) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(row.payload);
    return Array.isArray(parsed) ? (parsed as CachedTmdbSourceRecord[]) : null;
  } catch {
    return null;
  }
}

export function saveTmdbSources(
  canonicalKey: string,
  sources: CachedTmdbSourceRecord[],
  options: { db?: DatabaseType; now?: number } = {},
): void {
  const db = options.db ?? getDefaultDb();
  ensureTmdbCacheSchema(db);
  const now = options.now ?? Date.now();

  db.prepare(
    `INSERT OR REPLACE INTO tmdb_source_matches (canonical_key, payload, is_empty, updated_at)
     VALUES (?, ?, ?, ?)`,
  ).run(canonicalKey, JSON.stringify(sources), sources.length === 0 ? 1 : 0, now);
}
