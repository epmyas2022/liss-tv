import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database, { type Database as DatabaseType } from "better-sqlite3";
import type { MediaType } from "@/types/movie";

const DB_PATH = path.join(process.cwd(), "data", "movies.db");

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
  createdBy?: string;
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
  created_by: string;
  created_at: number;
}

function ensureCustomSourcesSchema(db: DatabaseType): void {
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
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      UNIQUE(media_type, tmdb_id, season, episode, source_url)
    );
    CREATE INDEX IF NOT EXISTS idx_custom_sources_target
      ON custom_sources (media_type, tmdb_id, season, episode, created_at DESC);
  `);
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
      `SELECT id, media_type, tmdb_id, season, episode, source_url, host_name,
              language, label, video_title, duration_seconds, created_by, created_at
       FROM custom_sources
       WHERE media_type = ? AND tmdb_id = ? AND season = ? AND episode = ?
       ORDER BY created_at DESC`,
    )
    .all(target.mediaType, target.tmdbId, season, episode) as RawCustomSourceRow[];

  return rows.map(mapRow);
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
      `SELECT id, media_type, tmdb_id, season, episode, source_url, host_name,
              language, label, video_title, duration_seconds, created_by, created_at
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

  db.prepare(
    `INSERT INTO custom_sources (
      id, media_type, tmdb_id, season, episode, source_url, host_name,
      language, label, video_title, duration_seconds, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(media_type, tmdb_id, season, episode, source_url) DO UPDATE SET
      host_name = excluded.host_name,
      language = excluded.language,
      label = excluded.label,
      video_title = excluded.video_title,
      duration_seconds = excluded.duration_seconds,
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
    (input.createdBy ?? "").trim(),
    createdAt,
  );

  const row = db
    .prepare(
      `SELECT id, media_type, tmdb_id, season, episode, source_url, host_name,
              language, label, video_title, duration_seconds, created_by, created_at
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
