import { unpackDeanEdwards } from "@/strategies/_shared/extractors/dean-edwards";
import { extractVimeosM3u8 as extractSharedVimeosM3u8 } from "@/strategies/_shared/extractors/vimeos.extractor";
import { CINECALIDAD_BASE_URL } from "../client";

export const unpackVimeosPacker = unpackDeanEdwards;

export async function extractVimeosM3u8(
  embedUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | null> {
  return extractSharedVimeosM3u8(embedUrl, {
    referer: `${CINECALIDAD_BASE_URL}/`,
    fetchFn,
  });
}
