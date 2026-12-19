export type HosterMediaType = "hls" | "mp4";

export interface HosterExtractOptions {
  referer?: string;
  fetchFn?: typeof fetch;
}

export interface HosterExtractor {
  readonly name: string;
  readonly priority: number;
  readonly mediaType?: HosterMediaType;
  canHandle(serverName: string, embedUrl?: string): boolean;
  extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null>;
  extractCandidates?(embedUrl: string, options?: HosterExtractOptions): Promise<string[]>;
}
