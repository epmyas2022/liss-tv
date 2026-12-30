import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database, { type Database as DatabaseType } from "better-sqlite3";
import type { MediaType } from "@/types/movie";

const DB_PATH = path.join(process.cwd(), "data", "movies.db");
const initializedDbs = new WeakSet<DatabaseType>();

declare global {
  var __customSourcesDb: DatabaseType | undefined;
}

export interface CustomSourceTarget {
  mediaType: MediaType;
  tmdbId: number;
  season?: number;
  episode?: number;
}

export interface CustomSourceRecord {
  id: string;
  mediaType: MediaType;
  tmdbId: number;
  season: number;
  episode: number;
  sourceUrl: string;
  hostName: string;
  language: string;
  label: string;
  videoTitle: string;
  durationSeconds: number | null;
  maxQualityHeight: number | null;
  availableQualities: string[];
  mediaTitle: string;
  mediaYear: string;
  posterUrl: string;
  createdBy: string;
  createdAt: number;
}

export interface UpsertCustomSourceInput {
  mediaType: MediaType;
  tmdbId: number;
  season?: number;
  episode?: number;
  sourceUrl: string;
  hostName: string;
  language: string;
  label: string;
  videoTitle?: string;
  durationSeconds?: number | null;
  maxQualityHeight?: number | null;
  availableQualities?: string[];
  mediaTitle?: string;
  mediaYear?: string;
  posterUrl?: string;
  createdBy?: string;
}

export interface ListAllCustomSourcesFilters {
  search?: string;
  mediaType?: MediaType;
  minQualityHeight?: number;
}

export interface CustomSourceStoreOptions {
  db?: DatabaseType;
  now?: number;
}

interface RawCustomSourceRow {
  id: string;
  media_type: string;
  tmdb_id: number;
  season: number;
  episode: number;
  source_url: string;
  host_name: string;
  language: string;
  label: string;
  video_title: string;
  duration_seconds: number | null;
  max_quality_height: number | null;
  available_qualities: string | null;
  media_title: string | null;
  media_year: string | null;
  poster_url: string | null;
  created_by: string;
  created_at: number;
}

const SELECT_COLUMNS = `
  id, media_type, tmdb_id, season, episode, source_url, host_name,
  language, label, video_title, duration_seconds,
  max_quality_height, available_qualities, media_title, media_year, poster_url,
  created_by, created_at
`;

const MIGRATION_COLUMNS: readonly { name: string; sql: string }[] = [
  { name: "max_quality_height", sql: "ALTER TABLE custom_sources ADD COLUMN max_quality_height INTEGER" },
  { name: "available_qualities", sql: "ALTER TABLE custom_sources ADD COLUMN available_qualities TEXT NOT NULL DEFAULT '[]'" },
  { name: "media_title", sql: "ALTER TABLE custom_sources ADD COLUMN media_title TEXT NOT NULL DEFAULT ''" },
  { name: "media_year", sql: "ALTER TABLE custom_sources ADD COLUMN media_year TEXT NOT NULL DEFAULT ''" },
  { name: "poster_url", sql: "ALTER TABLE custom_sources ADD COLUMN poster_url TEXT NOT NULL DEFAULT ''" },
];

function ensureCustomSourcesSchema(db: DatabaseType): void {
  if (initializedDbs.has(db)) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS custom_sources (
      id TEXT PRIMARY KEY,
      media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'serie')),
      tmdb_id INTEGER NOT NULL,
      season INTEGER NOT NULL DEFAULT 0,
      episode INTEGER NOT NULL DEFAULT 0,
      source_url TEXT NOT NULL,
      host_name TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'Latino',
      label TEXT NOT NULL,
      video_title TEXT NOT NULL DEFAULT '',
      duration_seconds INTEGER,
      max_quality_height INTEGER,
      available_qualities TEXT NOT NULL DEFAULT '[]',
      media_title TEXT NOT NULL DEFAULT '',
      media_year TEXT NOT NULL DEFAULT '',
      poster_url TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      UNIQUE(media_type, tmdb_id, season, episode, source_url)
    );
    CREATE INDEX IF NOT EXISTS idx_custom_sources_target
      ON custom_sources (media_type, tmdb_id, season, episode, created_at DESC);
  `);

  const existingColumns = new Set(
    (
      db.prepare("PRAGMA table_info(custom_sources)").all() as { name: string }[]
    ).map((col) => col.name),
  );

  for (const col of MIGRATION_COLUMNS) {
    if (!existingColumns.has(col.name)) {
      db.exec(col.sql);
    }
  }

  initializedDbs.add(db);
}

function getDefaultDb(): DatabaseType {
  if (!global.__customSourcesDb) {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    ensureCustomSourcesSchema(db);
    global.__customSourcesDb = db;
  }
  return global.__customSourcesDb;
}

function normalizeCoords(target: CustomSourceTarget): { season: number; episode: number } {
  if (target.mediaType === "movie") {
    return { season: 0, episode: 0 };
  }
  const season =
    typeof target.season === "number" && Number.isInteger(target.season) && target.season > 0
      ? target.season
      : 0;
  const episode =
    typeof target.episode === "number" && Number.isInteger(target.episode) && target.episode > 0
      ? target.episode
      : 0;
  return { season, episode };
}

function parseQualitiesJson(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
  } catch {
    return [];
  }
}

function mapRow(row: RawCustomSourceRow): CustomSourceRecord {
  return {
    id: row.id,
    mediaType: row.media_type === "serie" ? "serie" : "movie",
    tmdbId: row.tmdb_id,
    season: row.season,
    episode: row.episode,
    sourceUrl: row.source_url,
    hostName: row.host_name,
    language: row.language,
    label: row.label,
    videoTitle: row.video_title,
    durationSeconds: typeof row.duration_seconds === "number" ? row.duration_seconds : null,
    maxQualityHeight:
      typeof row.max_quality_height === "number" && Number.isFinite(row.max_quality_height)
        ? row.max_quality_height
        : null,
    availableQualities: parseQualitiesJson(row.available_qualities),
    mediaTitle: row.media_title ?? "",
    mediaYear: row.media_year ?? "",
    posterUrl: row.poster_url ?? "",
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

export function listCustomSources(
  target: CustomSourceTarget,
  options: CustomSourceStoreOptions = {},
): CustomSourceRecord[] {
  const db = options.db ?? getDefaultDb();
  ensureCustomSourcesSchema(db);
  const { season, episode } = normalizeCoords(target);

  const rows = db
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM custom_sources
       WHERE media_type = ? AND tmdb_id = ? AND season = ? AND episode = ?
       ORDER BY created_at DESC`,
    )
    .all(target.mediaType, target.tmdbId, season, episode) as RawCustomSourceRow[];

  return rows.map(mapRow);
}

export function listAllCustomSources(
  filters: ListAllCustomSourcesFilters = {},
  options: CustomSourceStoreOptions = {},
): CustomSourceRecord[] {
  const db = options.db ?? getDefaultDb();
  ensureCustomSourcesSchema(db);

  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (filters.mediaType === "movie" || filters.mediaType === "serie") {
    clauses.push("media_type = ?");
    params.push(filters.mediaType);
  }

  if (
    typeof filters.minQualityHeight === "number" &&
    Number.isFinite(filters.minQualityHeight) &&
    filters.minQualityHeight > 0
  ) {
    clauses.push("max_quality_height IS NOT NULL AND max_quality_height >= ?");
    params.push(Math.floor(filters.minQualityHeight));
  }

  const trimmedSearch = filters.search?.trim().toLowerCase();
  if (trimmedSearch) {
    const likePattern = `%${trimmedSearch}%`;
    clauses.push(
      `(LOWER(media_title) LIKE ? OR LOWER(video_title) LIKE ? OR LOWER(label) LIKE ? OR LOWER(host_name) LIKE ? OR LOWER(source_url) LIKE ? OR CAST(tmdb_id AS TEXT) = ?)`,
    );
    params.push(
      likePattern,
      likePattern,
      likePattern,
      likePattern,
      likePattern,
      trimmedSearch,
    );
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM custom_sources
       ${whereSql}
       ORDER BY created_at DESC`,
    )
    .all(...params) as RawCustomSourceRow[];

  return rows.map(mapRow);
}

export function getCustomSourceCountsByEpisode(
  tmdbId: number,
  options: CustomSourceStoreOptions = {},
): Record<string, number> {
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return {};

  const db = options.db ?? getDefaultDb();
  ensureCustomSourcesSchema(db);

  const rows = db
    .prepare(
      `SELECT season, episode, COUNT(*) AS cnt
       FROM custom_sources
       WHERE media_type = 'serie' AND tmdb_id = ? AND season > 0 AND episode > 0
       GROUP BY season, episode`,
    )
    .all(tmdbId) as { season: number; episode: number; cnt: number }[];

  const counts: Record<string, number> = {};
  for (const row of rows) {
    counts[`${row.season}:${row.episode}`] = row.cnt;
  }
  return counts;
}

export function getCustomSourceById(
  id: string,
  options: CustomSourceStoreOptions = {},
): CustomSourceRecord | null {
  const trimmed = id.trim();
  if (!trimmed) return null;

  const db = options.db ?? getDefaultDb();
  ensureCustomSourcesSchema(db);
  const row = db
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM custom_sources
       WHERE id = ?`,
    )
    .get(trimmed) as RawCustomSourceRow | undefined;

  return row ? mapRow(row) : null;
}

export function upsertCustomSource(
  input: UpsertCustomSourceInput,
  options: CustomSourceStoreOptions = {},
): CustomSourceRecord {
  const db = options.db ?? getDefaultDb();
  ensureCustomSourcesSchema(db);

  const { season, episode } = normalizeCoords(input);
  const createdAt = options.now ?? Date.now();
  const newId = crypto.randomUUID();
  const normalizedQualities = Array.isArray(input.availableQualities)
    ? input.availableQualities.filter((q) => typeof q === "string" && q.trim().length > 0)
    : [];
  const maxQualityHeight =
    typeof input.maxQualityHeight === "number" &&
    Number.isFinite(input.maxQualityHeight) &&
    input.maxQualityHeight > 0
      ? Math.round(input.maxQualityHeight)
      : null;

  db.prepare(
    `INSERT INTO custom_sources (
      id, media_type, tmdb_id, season, episode, source_url, host_name,
      language, label, video_title, duration_seconds,
      max_quality_height, available_qualities, media_title, media_year, poster_url,
      created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(media_type, tmdb_id, season, episode, source_url) DO UPDATE SET
      host_name = excluded.host_name,
      language = excluded.language,
      label = excluded.label,
      video_title = excluded.video_title,
      duration_seconds = excluded.duration_seconds,
      max_quality_height = COALESCE(excluded.max_quality_height, custom_sources.max_quality_height),
      available_qualities = CASE
        WHEN excluded.available_qualities != '[]' THEN excluded.available_qualities
        ELSE custom_sources.available_qualities
      END,
      media_title = CASE
        WHEN excluded.media_title != '' THEN excluded.media_title
        ELSE custom_sources.media_title
      END,
      media_year = CASE
        WHEN excluded.media_year != '' THEN excluded.media_year
        ELSE custom_sources.media_year
      END,
      poster_url = CASE
        WHEN excluded.poster_url != '' THEN excluded.poster_url
        ELSE custom_sources.poster_url
      END,
      created_by = excluded.created_by,
      created_at = excluded.created_at`,
  ).run(
    newId,
    input.mediaType,
    input.tmdbId,
    season,
    episode,
    input.sourceUrl.trim(),
    input.hostName.trim(),
    input.language.trim() || "Latino",
    input.label.trim(),
    (input.videoTitle ?? "").trim(),
    input.durationSeconds ?? null,
    maxQualityHeight,
    JSON.stringify(normalizedQualities),
    (input.mediaTitle ?? "").trim(),
    (input.mediaYear ?? "").trim(),
    (input.posterUrl ?? "").trim(),
    (input.createdBy ?? "").trim(),
    createdAt,
  );

  const row = db
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM custom_sources
       WHERE media_type = ? AND tmdb_id = ? AND season = ? AND episode = ? AND source_url = ?`,
    )
    .get(
      input.mediaType,
      input.tmdbId,
      season,
      episode,
      input.sourceUrl.trim(),
    ) as RawCustomSourceRow;

  return mapRow(row);
}

export function deleteCustomSource(
  id: string,
  options: CustomSourceStoreOptions = {},
): boolean {
  const trimmed = id.trim();
  if (!trimmed) return false;

  const db = options.db ?? getDefaultDb();
  ensureCustomSourcesSchema(db);
  const res = db.prepare("DELETE FROM custom_sources WHERE id = ?").run(trimmed);
  return res.changes > 0;
}
