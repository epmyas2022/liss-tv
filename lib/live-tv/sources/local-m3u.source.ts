import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { LivePlaylistError, type PlaylistConfigEntry } from "@/lib/live-tv/types";
import type { PlaylistSourceStrategy } from "@/lib/live-tv/sources/types";

const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

export class LocalM3uSource implements PlaylistSourceStrategy {
  public readonly kind = "local-m3u";
  private readonly baseDir: string;

  constructor(baseDir: string = process.cwd()) {
    this.baseDir = baseDir;
  }

  public supports(source: string): boolean {
    const trimmed = source.trim();
    return Boolean(trimmed) && !URI_SCHEME_PATTERN.test(trimmed);
  }

  public async load(descriptor: PlaylistConfigEntry): Promise<string> {
    const rawPath = descriptor.source.trim();
    const resolvedPath = isAbsolute(rawPath) ? rawPath : resolve(this.baseDir, rawPath);

    try {
      return await readFile(resolvedPath, "utf8");
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new LivePlaylistError(
        "LOAD_ERROR",
        `Failed to read local playlist "${descriptor.name}" at "${rawPath}": ${message}`,
        { cause: error },
      );
    }
  }
}
