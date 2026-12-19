export interface HosterExtractOptions {
  referer?: string;
  fetchFn?: typeof fetch;
}

export interface HosterExtractor {
  readonly name: string;
  readonly priority: number;
  canHandle(serverName: string, embedUrl?: string): boolean;
  extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null>;
  extractCandidates?(embedUrl: string, options?: HosterExtractOptions): Promise<string[]>;
}
