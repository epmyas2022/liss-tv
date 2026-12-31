import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database, { type Database as DatabaseType } from "better-sqlite3";
import type { MediaType } from "@/types/movie";

const DB_PATH = path.join(process.cwd(), "data", "movies.db");
const MAX_ERROR_LENGTH = 400;
const initializedDbs = new WeakSet<DatabaseType>();

declare global {
  var __pendingReviewsDb: DatabaseType | undefined;
}

export type PendingReviewReason =
  | "no_traditional_sources"
  | "only_unverified_matches"
  | "traditional_providers_failed"
  | "playback_error";

export type PendingReviewStatus = "pending" | "resolved" | "dismissed";

export interface PendingReviewTarget {
  mediaType: MediaType;
  tmdbId: number;
  season?: number;
  episode?: number;
}

export interface PendingReviewRecord {
  id: string;
  mediaType: MediaType;
  tmdbId: number;
  season: number;
  episode: number;
  mediaTitle: string;
  mediaYear: string;
  posterUrl: string;
  reason: PendingReviewReason;
  lastError: string;
  failureCount: number;
  status: PendingReviewStatus;
  firstFailedAt: number;
  lastFailedAt: number;
  resolvedAt: number | null;
}

export interface RecordPendingReviewInput extends PendingReviewTarget {
  mediaTitle?: string;
  mediaYear?: string;
  posterUrl?: string;
  reason: PendingReviewReason;
  lastError?: string;
}

export interface ListPendingReviewsFilters {
  search?: string;
  mediaType?: MediaType;
  status?: PendingReviewStatus;
}

export interface PendingReviewStoreOptions {
  db?: DatabaseType;
  now?: number;
}

interface RawPendingReviewRow {
  id: string;
  media_type: string;
  tmdb_id: number;
  season: number;
  episode: number;
  media_title: string | null;
  media_year: string | null;
  poster_url: string | null;
  reason: string;
  last_error: string | null;
  failure_count: number;
  status: string;
  first_failed_at: number;
  last_failed_at: number;
  resolved_at: number | null;
}

const SELECT_COLUMNS = `
  id, media_type, tmdb_id, season, episode,
  media_title, media_year, poster_url,
  reason, last_error, failure_count, status,
  first_failed_at, last_failed_at, resolved_at
`;

const VALID_REASONS: ReadonlySet<PendingReviewReason> = new Set([
  "no_traditional_sources",
  "only_unverified_matches",
  "traditional_providers_failed",
  "playback_error",
]);

function ensurePendingReviewsSchema(db: DatabaseType): void {
  if (initializedDbs.has(db)) return;

  db.exec(`
    CREATE TABLE IF NOT EXISTS pending_review_sources (
      id TEXT PRIMARY KEY,
      media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'serie')),
      tmdb_id INTEGER NOT NULL,
      season INTEGER NOT NULL DEFAULT 0,
      episode INTEGER NOT NULL DEFAULT 0,
      media_title TEXT NOT NULL DEFAULT '',
      media_year TEXT NOT NULL DEFAULT '',
      poster_url TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT 'no_traditional_sources',
      last_error TEXT NOT NULL DEFAULT '',
      failure_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved', 'dismissed')),
      first_failed_at INTEGER NOT NULL,
      last_failed_at INTEGER NOT NULL,
      resolved_at INTEGER,
      UNIQUE(media_type, tmdb_id, season, episode)
    );
    CREATE INDEX IF NOT EXISTS idx_pending_review_status_time
      ON pending_review_sources (status, last_failed_at DESC);
  `);

  initializedDbs.add(db);
}

function getDefaultDb(): DatabaseType {
  if (!global.__pendingReviewsDb) {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    ensurePendingReviewsSchema(db);
    global.__pendingReviewsDb = db;
  }
  return global.__pendingReviewsDb;
}

function validateAndNormalizeCoords(
  target: PendingReviewTarget,
): { mediaType: MediaType; tmdbId: number; season: number; episode: number } | null {
  if (target.mediaType !== "movie" && target.mediaType !== "serie") {
    return null;
  }
  if (!Number.isInteger(target.tmdbId) || target.tmdbId <= 0) {
    return null;
  }
  if (target.mediaType === "movie") {
    return {
      mediaType: "movie",
      tmdbId: target.tmdbId,
      season: 0,
      episode: 0,
    };
  }
  if (
    typeof target.season !== "number" ||
    !Number.isInteger(target.season) ||
    target.season <= 0 ||
    typeof target.episode !== "number" ||
    !Number.isInteger(target.episode) ||
    target.episode <= 0
  ) {
    return null;
  }
  return {
    mediaType: "serie",
    tmdbId: target.tmdbId,
    season: target.season,
    episode: target.episode,
  };
}

function normalizeReason(reason: string): PendingReviewReason {
  if (VALID_REASONS.has(reason as PendingReviewReason)) {
    return reason as PendingReviewReason;
  }
  return "no_traditional_sources";
}

function normalizeStatus(status: string): PendingReviewStatus {
  if (status === "resolved" || status === "dismissed") {
    return status;
  }
  return "pending";
}

function mapRow(row: RawPendingReviewRow): PendingReviewRecord {
  return {
    id: row.id,
    mediaType: row.media_type === "serie" ? "serie" : "movie",
    tmdbId: row.tmdb_id,
    season: row.season,
    episode: row.episode,
    mediaTitle: row.media_title ?? "",
    mediaYear: row.media_year ?? "",
    posterUrl: row.poster_url ?? "",
    reason: normalizeReason(row.reason),
    lastError: row.last_error ?? "",
    failureCount: row.failure_count,
    status: normalizeStatus(row.status),
    firstFailedAt: row.first_failed_at,
    lastFailedAt: row.last_failed_at,
    resolvedAt: typeof row.resolved_at === "number" ? row.resolved_at : null,
  };
}

export function recordPendingReview(
  input: RecordPendingReviewInput,
  options: PendingReviewStoreOptions = {},
): PendingReviewRecord | null {
  const coords = validateAndNormalizeCoords(input);
  if (!coords) return null;

  const db = options.db ?? getDefaultDb();
  ensurePendingReviewsSchema(db);

  const now = options.now ?? Date.now();
  const id = crypto.randomUUID();
  const mediaTitle = (input.mediaTitle ?? "").trim();
  const mediaYear = (input.mediaYear ?? "").trim();
  const posterUrl = (input.posterUrl ?? "").trim();
  const reason = normalizeReason(input.reason);
  const lastError = (input.lastError ?? "").trim().slice(0, MAX_ERROR_LENGTH);

  db.prepare(
    `INSERT INTO pending_review_sources (
      id, media_type, tmdb_id, season, episode,
      media_title, media_year, poster_url,
      reason, last_error, failure_count, status,
      first_failed_at, last_failed_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?, NULL)
    ON CONFLICT(media_type, tmdb_id, season, episode) DO UPDATE SET
      media_title = CASE
        WHEN pending_review_sources.media_title = '' THEN excluded.media_title
        ELSE pending_review_sources.media_title
      END,
      media_year = CASE
        WHEN pending_review_sources.media_year = '' THEN excluded.media_year
        ELSE pending_review_sources.media_year
      END,
      poster_url = CASE
        WHEN pending_review_sources.poster_url = '' THEN excluded.poster_url
        ELSE pending_review_sources.poster_url
      END,
      reason = excluded.reason,
      last_error = CASE
        WHEN excluded.last_error != '' THEN excluded.last_error
        ELSE pending_review_sources.last_error
      END,
      failure_count = pending_review_sources.failure_count + 1,
      status = CASE
        WHEN pending_review_sources.status = 'dismissed' THEN 'dismissed'
        ELSE 'pending'
      END,
      last_failed_at = excluded.last_failed_at,
      resolved_at = CASE
        WHEN pending_review_sources.status = 'dismissed' THEN pending_review_sources.resolved_at
        ELSE NULL
      END`,
  ).run(
    id,
    coords.mediaType,
    coords.tmdbId,
    coords.season,
    coords.episode,
    mediaTitle,
    mediaYear,
    posterUrl,
    reason,
    lastError,
    now,
    now,
  );

  const row = db
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM pending_review_sources
       WHERE media_type = ? AND tmdb_id = ? AND season = ? AND episode = ?`,
    )
    .get(
      coords.mediaType,
      coords.tmdbId,
      coords.season,
      coords.episode,
    ) as RawPendingReviewRow;

  return mapRow(row);
}

export function listPendingReviews(
  filters: ListPendingReviewsFilters = {},
  options: PendingReviewStoreOptions = {},
): PendingReviewRecord[] {
  const db = options.db ?? getDefaultDb();
  ensurePendingReviewsSchema(db);

  const status: PendingReviewStatus = filters.status ?? "pending";
  const clauses: string[] = ["status = ?"];
  const params: (string | number)[] = [status];

  if (filters.mediaType === "movie" || filters.mediaType === "serie") {
    clauses.push("media_type = ?");
    params.push(filters.mediaType);
  }

  const trimmedSearch = filters.search?.trim().toLowerCase();
  if (trimmedSearch) {
    const likePattern = `%${trimmedSearch}%`;
    clauses.push(
      `(LOWER(media_title) LIKE ? OR LOWER(last_error) LIKE ? OR CAST(tmdb_id AS TEXT) = ?)`,
    );
    params.push(likePattern, likePattern, trimmedSearch);
  }

  const rows = db
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM pending_review_sources
       WHERE ${clauses.join(" AND ")}
       ORDER BY last_failed_at DESC`,
    )
    .all(...params) as RawPendingReviewRow[];

  return rows.map(mapRow);
}

export function markPendingReviewResolved(
  target: PendingReviewTarget,
  options: PendingReviewStoreOptions = {},
): boolean {
  const coords = validateAndNormalizeCoords(target);
  if (!coords) return false;

  const db = options.db ?? getDefaultDb();
  ensurePendingReviewsSchema(db);

  const now = options.now ?? Date.now();
  const res = db
    .prepare(
      `UPDATE pending_review_sources
       SET status = 'resolved', resolved_at = ?
       WHERE media_type = ? AND tmdb_id = ? AND season = ? AND episode = ?
         AND status != 'resolved'`,
    )
    .run(now, coords.mediaType, coords.tmdbId, coords.season, coords.episode);

  return res.changes > 0;
}

export function dismissPendingReview(
  id: string,
  options: PendingReviewStoreOptions = {},
): boolean {
  const trimmed = id.trim();
  if (!trimmed) return false;

  const db = options.db ?? getDefaultDb();
  ensurePendingReviewsSchema(db);

  const res = db
    .prepare(
      `UPDATE pending_review_sources
       SET status = 'dismissed'
       WHERE id = ? AND status != 'dismissed'`,
    )
    .run(trimmed);

  return res.changes > 0;
}

export function countPendingReviews(
  options: PendingReviewStoreOptions = {},
): number {
  const db = options.db ?? getDefaultDb();
  ensurePendingReviewsSchema(db);

  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM pending_review_sources
       WHERE status = 'pending'`,
    )
    .get() as { cnt: number };

  return row?.cnt ?? 0;
}
