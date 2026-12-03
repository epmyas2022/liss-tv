import type { PlaylistConfigEntry } from "@/lib/live-tv/types";

export interface PlaylistSourceStrategy {
  readonly kind: string;
  supports(source: string): boolean;
  load(descriptor: PlaylistConfigEntry): Promise<string>;
}
