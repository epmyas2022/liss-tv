import { DoodstreamExtractor } from "./doodstream.extractor";
import { DroploadExtractor } from "./dropload.extractor";
import { FastreamExtractor } from "./fastream.extractor";
import { MediaFireExtractor } from "./mediafire.extractor";
import { OkRuExtractor } from "./okru.extractor";
import { StreamwishExtractor } from "./streamwish.extractor";
import { SupervideoExtractor } from "./supervideo.extractor";
import { VidaraExtractor } from "./vidara.extractor";
import { VidhideExtractor } from "./vidhide.extractor";
import { VimeosExtractor } from "./vimeos.extractor";
import { VoeExtractor } from "./voe.extractor";
import { isDeadCdn } from "./dean-edwards";
import type { HosterExtractOptions, HosterExtractor } from "./types";

export type { HosterExtractOptions, HosterExtractor, HosterMediaType } from "./types";
export type {
  DetailedStreamHealthChecker,
  StreamHealthChecker,
  StreamHealthCheckOptions,
  StreamHealthResult,
  StreamHealthStatus,
} from "./health";
export {
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  formatDirectVideoProxyUrl,
  formatM3u8ProxyUrl,
  pickSampleSegmentUris,
  verifyHlsManifestHealth,
} from "./health";
export {
  DEAD_CDNS,
  DEGRADED_STREAM_HOSTS,
  extractM3u8CandidatesFromUnpacked,
  extractM3u8FromUnpacked,
  isDeadCdn,
  isDegradedStreamHost,
  orderResolvedStreamsByReliability,
  unpackDeanEdwards,
} from "./dean-edwards";
export { VimeosExtractor, extractVimeosM3u8 } from "./vimeos.extractor";
export {
  StreamwishExtractor,
  extractStreamwishCandidates,
  extractStreamwishM3u8,
} from "./streamwish.extractor";
export {
  DoodstreamExtractor,
  extractDoodstreamMp4,
} from "./doodstream.extractor";
export { VoeExtractor, extractVoeM3u8 } from "./voe.extractor";
export { VidaraExtractor, extractVidaraM3u8 } from "./vidara.extractor";
export {
  VidhideExtractor,
  extractVidhideCandidates,
  extractVidhideM3u8,
} from "./vidhide.extractor";
export {
  DroploadExtractor,
  extractDroploadM3u8,
} from "./dropload.extractor";
export {
  SupervideoExtractor,
  extractSupervideoM3u8,
} from "./supervideo.extractor";
export {
  FastreamExtractor,
  extractFastreamCandidates,
  extractFastreamM3u8,
} from "./fastream.extractor";
export {
  OKRU_REFERER,
  OkRuExtractor,
  extractIframeSrc,
  fetchOkRuMetadata,
  normalizeOkRuUrl,
  parseOkRuMetadataFromHtml,
  type OkRuVideoMetadata,
} from "./okru.extractor";
export {
  MEDIAFIRE_REFERER,
  MediaFireExtractor,
  fetchMediaFireMetadata,
  normalizeMediaFireUrl,
  parseMediaFireMetadataFromHtml,
  type MediaFireMetadata,
} from "./mediafire.extractor";

export const DEFAULT_HOSTER_EXTRACTORS: readonly HosterExtractor[] = [
  new VidaraExtractor(),
  new FastreamExtractor(),
  new StreamwishExtractor(),
  new DoodstreamExtractor(),
  new VoeExtractor(),
  new VidhideExtractor(),
  new DroploadExtractor(),
  new SupervideoExtractor(),
  new VimeosExtractor(),
  new OkRuExtractor(),
  new MediaFireExtractor(),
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

export async function extractHosterCandidateUrls(
  extractor: HosterExtractor,
  embedUrl: string,
  options?: HosterExtractOptions,
): Promise<string[]> {
  if (extractor.extractCandidates) {
    const candidates = await extractor.extractCandidates(embedUrl, options);
    return candidates.filter((url) => Boolean(url) && !isDeadCdn(url));
  }
  const single = await extractor.extract(embedUrl, options);
  return single && !isDeadCdn(single) ? [single] : [];
}
