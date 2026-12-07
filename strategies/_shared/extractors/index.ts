import { StreamwishExtractor } from "./streamwish.extractor";
import { VidhideExtractor } from "./vidhide.extractor";
import { VimeosExtractor } from "./vimeos.extractor";
import { VoeExtractor } from "./voe.extractor";
import type { HosterExtractor } from "./types";

export type { HosterExtractOptions, HosterExtractor } from "./types";
export type { StreamHealthChecker } from "./health";
export { formatM3u8ProxyUrl, verifyHlsManifestHealth } from "./health";
export {
  DEAD_CDNS,
  extractM3u8FromUnpacked,
  isDeadCdn,
  unpackDeanEdwards,
} from "./dean-edwards";
export { VimeosExtractor, extractVimeosM3u8 } from "./vimeos.extractor";
export { StreamwishExtractor, extractStreamwishM3u8 } from "./streamwish.extractor";
export { VoeExtractor, extractVoeM3u8 } from "./voe.extractor";
export { VidhideExtractor, extractVidhideM3u8 } from "./vidhide.extractor";
export { DroploadExtractor, extractDroploadM3u8 } from "./dropload.extractor";
export { SupervideoExtractor, extractSupervideoM3u8 } from "./supervideo.extractor";

export const DEFAULT_HOSTER_EXTRACTORS: readonly HosterExtractor[] = [
  new VimeosExtractor(),
  new StreamwishExtractor(),
  new VoeExtractor(),
  new VidhideExtractor(),
];

export function findHosterExtractor(
  serverName: string,
  embedUrl = "",
  extractors: readonly HosterExtractor[] = DEFAULT_HOSTER_EXTRACTORS,
): HosterExtractor | undefined {
  return extractors.find((extractor) => extractor.canHandle(serverName, embedUrl));
}

export function getHosterPriority(
  serverName: string,
  embedUrl = "",
  extractors: readonly HosterExtractor[] = DEFAULT_HOSTER_EXTRACTORS,
): number {
  const matched = findHosterExtractor(serverName, embedUrl, extractors);
  return matched ? matched.priority : Number.MAX_SAFE_INTEGER;
}
