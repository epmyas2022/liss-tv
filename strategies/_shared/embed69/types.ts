import type {
  DetailedStreamHealthChecker,
  StreamHealthChecker,
} from "../extractors/health";
import type { HosterExtractor } from "../extractors/types";

export type { DetailedStreamHealthChecker, StreamHealthChecker };

export interface Embed69Entry {
  servername: string;
  link: string;
  type?: string;
}

export interface Embed69LanguageGroup {
  file_id?: number | string;
  video_language: string;
  sortedEmbeds: Embed69Entry[];
  downloadEmbeds?: Embed69Entry[];
}

export interface ParsedVidurlPayload {
  challenge: string;
  salt: string;
  groups: Embed69LanguageGroup[];
}

export interface ResolveVidurlOptions {
  defaultReferer: string;
  preferredLanguage?: string;
  extractors?: readonly HosterExtractor[];
  fetchFn?: typeof fetch;
  validateStream?: StreamHealthChecker;
  checkStreamHealth?: DetailedStreamHealthChecker;
  maxDurationMs?: number;
  logPrefix?: string;
  sourceLabel?: string;
}

export type VidurlResolverErrorCode =
  | "MISSING_KEYS"
  | "MISSING_DATALINK"
  | "PARSE_ERROR"
  | "NO_STREAMS";
