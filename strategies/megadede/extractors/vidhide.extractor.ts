import {
  extractVidhideM3u8 as extractSharedVidhideM3u8,
} from "@/strategies/_shared/extractors/vidhide.extractor";
import { MEGADEDE_BASE_URL } from "../client";

export {
  extractM3u8FromUnpacked,
  isDeadCdn,
  unpackDeanEdwards,
} from "@/strategies/_shared/extractors/dean-edwards";

export async function extractVidhideM3u8(embedUrl: string): Promise<string | null> {
  return extractSharedVidhideM3u8(embedUrl, { referer: `${MEGADEDE_BASE_URL}/` });
}
