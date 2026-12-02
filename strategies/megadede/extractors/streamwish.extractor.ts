import {
  extractStreamwishM3u8 as extractSharedStreamwishM3u8,
} from "@/strategies/_shared/extractors/streamwish.extractor";
import { MEGADEDE_BASE_URL } from "../client";

export async function extractStreamwishM3u8(
  embedUrl: string,
  depth = 0,
): Promise<string | null> {
  return extractSharedStreamwishM3u8(
    embedUrl,
    { referer: `${MEGADEDE_BASE_URL}/` },
    depth,
  );
}
