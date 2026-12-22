import {
  DEFAULT_HOSTER_EXTRACTORS,
  VidaraExtractor,
  extractVidaraM3u8,
  type HosterExtractor,
} from "@/strategies/_shared/extractors/index";

export interface Cuevana3ExtractedStream {
  url: string;
  referer: string;
}

export const CUEVANA3_HOSTER_EXTRACTORS: readonly HosterExtractor[] = [
  new VidaraExtractor(),
  ...DEFAULT_HOSTER_EXTRACTORS,
];

export async function extractCuevana3VidaraM3u8(
  embedUrl: string,
  fetchFn?: typeof fetch,
): Promise<Cuevana3ExtractedStream | null> {
  const url = await extractVidaraM3u8(embedUrl, { fetchFn });
  if (!url) return null;
  return { url, referer: `${new URL(embedUrl).origin}/` };
}
