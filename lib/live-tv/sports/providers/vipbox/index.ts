export {
  VipboxSportsProvider,
  type VipboxSportsProviderOptions,
} from "@/lib/live-tv/sports/providers/vipbox/provider";
export {
  decodeVipboxEncodedField,
  extractEmbedAttributes,
  extractSecKeyConfig,
  extractSiteConfig,
  extractStreamPageUrls,
  isDashDrmEmbedHtml,
  parseSlotFromTargetUrl,
  parseVipboxEventsHtml,
} from "@/lib/live-tv/sports/providers/vipbox/parser";
export {
  resolveVipboxStream,
  type VipboxResolverDeps,
} from "@/lib/live-tv/sports/providers/vipbox/resolver";
export {
  VIPBOX_BASE_URL,
  VIPBOX_FOOTBALL_LIST_PATH,
  VIPBOX_PROVIDER_ID,
  VIPBOX_PROVIDER_NAME,
  VIPBOX_SLOTS_PER_EVENT,
} from "@/lib/live-tv/sports/providers/vipbox/types";
