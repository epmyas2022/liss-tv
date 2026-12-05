import type { CuratedSourceDef } from "@/lib/live-tv/catalog/schema";
import type {
  DiscoveredPlaylist,
  DiscoveryQueryOptions,
  PlaylistDiscoveryStrategy,
} from "@/lib/live-tv/discovery/types";

export class CuratedUrlDiscovery implements PlaylistDiscoveryStrategy {
  readonly kind = "curated-url";

  private readonly sources: CuratedSourceDef[];

  constructor(sources: CuratedSourceDef[]) {
    this.sources = sources;
  }

  isEnabled(options: DiscoveryQueryOptions = {}): boolean {
    void options;
    return this.sources.length > 0;
  }

  async discover(options: DiscoveryQueryOptions = {}): Promise<DiscoveredPlaylist[]> {
    void options;
    return this.sources.map((src) => ({
      rawUrl: src.url,
      repo: "curated",
      path: src.name,
      sourceKind: this.kind,
    }));
  }
}
