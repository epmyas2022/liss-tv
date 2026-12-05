import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";

export interface CuratedSourceDef {
  name: string;
  url: string;
  regionHint?: string;
}

export interface GitHubQueryDef {
  query: string;
  days?: number;
  maxRepos?: number;
  maxFiles?: number;
}

export interface CatalogChannelDef {
  id: string;
  name: string;
  group: string;
  aliases: string[];
  excludeAliases?: string[];
  allowSpain?: boolean;
  allowForeignTld?: boolean;
  requireCountry?: string;
  logo?: string;
}

export interface LiveCatalogConfig {
  version: 1;
  sources: {
    curatedUrls: CuratedSourceDef[];
    githubQueries: GitHubQueryDef[];
    gitlabQueries?: GitHubQueryDef[];
  };
  globalExcludePatterns: string[];
  channels: CatalogChannelDef[];
}

export interface LoadCatalogOptions {
  catalogPath?: string;
  cwd?: string;
}

const DEFAULT_USER_CATALOG_REL = "data/live-catalog.json";
const DEFAULT_SHIPPED_CATALOG_REL = "config/live-catalog.default.json";
const HTTP_URL_PATTERN = /^https?:\/\//i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown, fieldPath: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid catalog config: "${fieldPath}" must be a non-empty string`);
  }
  return value.trim();
}

function readOptionalNonEmptyString(value: unknown, fieldPath: string): string | undefined {
  if (value === undefined) return undefined;
  return readNonEmptyString(value, fieldPath);
}

function readOptionalPositiveInt(value: unknown, fieldPath: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid catalog config: "${fieldPath}" must be a positive integer`);
  }
  return value;
}

function readStringArray(
  value: unknown,
  fieldPath: string,
  options: { requireNonEmpty?: boolean } = {},
): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid catalog config: "${fieldPath}" must be an array of strings`);
  }
  const result: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    result.push(readNonEmptyString(value[i], `${fieldPath}[${i}]`));
  }
  if (options.requireNonEmpty && result.length === 0) {
    throw new Error(`Invalid catalog config: "${fieldPath}" must contain at least one item`);
  }
  return result;
}

function parseCuratedSources(raw: unknown): CuratedSourceDef[] {
  if (!Array.isArray(raw)) {
    throw new Error('Invalid catalog config: "sources.curatedUrls" must be an array');
  }
  return raw.map((item, idx) => {
    if (!isRecord(item)) {
      throw new Error(`Invalid catalog config: "sources.curatedUrls[${idx}]" must be an object`);
    }
    const name = readNonEmptyString(item.name, `sources.curatedUrls[${idx}].name`);
    const url = readNonEmptyString(item.url, `sources.curatedUrls[${idx}].url`);
    if (!HTTP_URL_PATTERN.test(url)) {
      throw new Error(
        `Invalid catalog config: "sources.curatedUrls[${idx}].url" must start with http:// or https://`,
      );
    }
    const regionHint = readOptionalNonEmptyString(
      item.regionHint,
      `sources.curatedUrls[${idx}].regionHint`,
    );
    return {
      name,
      url,
      ...(regionHint ? { regionHint } : {}),
    };
  });
}

function parseRepoQueries(raw: unknown, fieldName: string): GitHubQueryDef[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Invalid catalog config: "sources.${fieldName}" must be an array`);
  }
  return raw.map((item, idx) => {
    if (!isRecord(item)) {
      throw new Error(`Invalid catalog config: "sources.${fieldName}[${idx}]" must be an object`);
    }
    const query = readNonEmptyString(item.query, `sources.${fieldName}[${idx}].query`);
    const days = readOptionalPositiveInt(item.days, `sources.${fieldName}[${idx}].days`);
    const maxRepos = readOptionalPositiveInt(
      item.maxRepos,
      `sources.${fieldName}[${idx}].maxRepos`,
    );
    const maxFiles = readOptionalPositiveInt(
      item.maxFiles,
      `sources.${fieldName}[${idx}].maxFiles`,
    );
    return {
      query,
      ...(days !== undefined ? { days } : {}),
      ...(maxRepos !== undefined ? { maxRepos } : {}),
      ...(maxFiles !== undefined ? { maxFiles } : {}),
    };
  });
}

function parseChannels(raw: unknown): CatalogChannelDef[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Invalid catalog config: "channels" must be a non-empty array');
  }

  const seenIds = new Set<string>();
  const channels: CatalogChannelDef[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isRecord(item)) {
      throw new Error(`Invalid catalog config: "channels[${i}]" must be an object`);
    }
    const id = readNonEmptyString(item.id, `channels[${i}].id`);
    if (seenIds.has(id)) {
      throw new Error(`Invalid catalog config: duplicate channel id "${id}"`);
    }
    seenIds.add(id);

    const name = readNonEmptyString(item.name, `channels[${i}].name`);
    const group = readNonEmptyString(item.group, `channels[${i}].group`);
    const aliases = readStringArray(item.aliases, `channels[${i}].aliases`, {
      requireNonEmpty: true,
    });
    const excludeAliases =
      item.excludeAliases === undefined
        ? undefined
        : readStringArray(item.excludeAliases, `channels[${i}].excludeAliases`);

    if (item.allowSpain !== undefined && typeof item.allowSpain !== "boolean") {
      throw new Error(`Invalid catalog config: "channels[${i}].allowSpain" must be a boolean`);
    }
    if (item.allowForeignTld !== undefined && typeof item.allowForeignTld !== "boolean") {
      throw new Error(
        `Invalid catalog config: "channels[${i}].allowForeignTld" must be a boolean`,
      );
    }
    const requireCountry = readOptionalNonEmptyString(
      item.requireCountry,
      `channels[${i}].requireCountry`,
    )?.toLowerCase();
    const logo = readOptionalNonEmptyString(item.logo, `channels[${i}].logo`);

    channels.push({
      id,
      name,
      group,
      aliases,
      ...(excludeAliases ? { excludeAliases } : {}),
      ...(item.allowSpain !== undefined ? { allowSpain: item.allowSpain } : {}),
      ...(item.allowForeignTld !== undefined
        ? { allowForeignTld: item.allowForeignTld }
        : {}),
      ...(requireCountry ? { requireCountry } : {}),
      ...(logo ? { logo } : {}),
    });
  }

  return channels;
}

export function parseLiveCatalogConfig(raw: unknown): LiveCatalogConfig {
  if (!isRecord(raw)) {
    throw new Error("Invalid catalog config: root must be an object");
  }
  if (raw.version !== 1) {
    throw new Error('Invalid catalog config: "version" must be 1');
  }
  if (!isRecord(raw.sources)) {
    throw new Error('Invalid catalog config: "sources" must be an object');
  }

  const curatedUrls = parseCuratedSources(raw.sources.curatedUrls);
  const githubQueries = parseRepoQueries(raw.sources.githubQueries, "githubQueries");
  const gitlabQueries =
    raw.sources.gitlabQueries !== undefined
      ? parseRepoQueries(raw.sources.gitlabQueries, "gitlabQueries")
      : undefined;
  const globalExcludePatterns = readStringArray(
    raw.globalExcludePatterns,
    "globalExcludePatterns",
  );
  const channels = parseChannels(raw.channels);

  return {
    version: 1,
    sources: {
      curatedUrls,
      githubQueries,
      ...(gitlabQueries ? { gitlabQueries } : {}),
    },
    globalExcludePatterns,
    channels,
  };
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readAndParseCatalogFile(filePath: string): Promise<LiveCatalogConfig> {
  const rawText = await readFile(filePath, "utf8");
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse catalog JSON at "${filePath}": ${message}`);
  }
  return parseLiveCatalogConfig(parsedJson);
}

export async function loadLiveCatalogConfig(
  options: LoadCatalogOptions = {},
): Promise<{ config: LiveCatalogConfig; sourcePath: string }> {
  const cwd = options.cwd ?? process.cwd();

  if (options.catalogPath) {
    const explicitPath = resolve(cwd, options.catalogPath);
    const config = await readAndParseCatalogFile(explicitPath);
    return { config, sourcePath: explicitPath };
  }

  const userCatalogPath = resolve(cwd, DEFAULT_USER_CATALOG_REL);
  if (await fileExists(userCatalogPath)) {
    const config = await readAndParseCatalogFile(userCatalogPath);
    return { config, sourcePath: userCatalogPath };
  }

  const defaultCatalogPath = resolve(cwd, DEFAULT_SHIPPED_CATALOG_REL);
  const config = await readAndParseCatalogFile(defaultCatalogPath);
  return { config, sourcePath: defaultCatalogPath };
}
