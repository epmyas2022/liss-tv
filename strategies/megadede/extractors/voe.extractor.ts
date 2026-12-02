import {
  extractVoeM3u8 as extractSharedVoeM3u8,
} from "@/strategies/_shared/extractors/voe.extractor";
import { MEGADEDE_BASE_URL } from "../client";

export async function extractVoeM3u8(embedUrl: string): Promise<string | null> {
  return extractSharedVoeM3u8(embedUrl, { referer: `${MEGADEDE_BASE_URL}/` });
}
