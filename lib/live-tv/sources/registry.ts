import { LivePlaylistError, type PlaylistConfigEntry } from "@/lib/live-tv/types";
import type { PlaylistSourceStrategy } from "@/lib/live-tv/sources/types";
import { LocalM3uSource } from "@/lib/live-tv/sources/local-m3u.source";
import {
  RemoteM3uSource,
  type RemoteM3uSourceOptions,
} from "@/lib/live-tv/sources/remote-m3u.source";

export class PlaylistSourceRegistry {
  private readonly strategies: PlaylistSourceStrategy[];

  constructor(initialStrategies: PlaylistSourceStrategy[] = []) {
    this.strategies = [...initialStrategies];
  }

  public register(strategy: PlaylistSourceStrategy): void {
    this.strategies.push(strategy);
  }

  public resolve(source: string): PlaylistSourceStrategy {
    const found = this.strategies.find((strategy) => strategy.supports(source));
    if (!found) {
      throw new LivePlaylistError(
        "CONFIG_ERROR",
        `No playlist source strategy supports "${source}"`,
      );
    }
    return found;
  }

  public async load(descriptor: PlaylistConfigEntry): Promise<string> {
    const strategy = this.resolve(descriptor.source);
    return strategy.load(descriptor);
  }
}

export interface DefaultRegistryOptions {
  remote?: RemoteM3uSourceOptions;
  baseDir?: string;
}

export function createDefaultSourceRegistry(
  options: DefaultRegistryOptions = {},
): PlaylistSourceRegistry {
  return new PlaylistSourceRegistry([
    new RemoteM3uSource(options.remote),
    new LocalM3uSource(options.baseDir),
  ]);
}
