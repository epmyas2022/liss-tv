import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const GITHUB_USER_AGENT = "liss-tv-live-discover/1.0";
const GITHUB_API_VERSION = "2022-11-28";
const ENV_FILE_CANDIDATES = [".env.local", ".env"] as const;

function readEnvKeyFromFile(filePath: string, key: string): string | undefined {
  if (!existsSync(filePath)) return undefined;
  try {
    const content = readFileSync(filePath, "utf8");
    const lines = content.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx <= 0) continue;
      const name = line.slice(0, eqIdx).trim().replace(/^export\s+/, "");
      if (name !== key) continue;
      let value = line.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1).trim();
      }
      if (value.length > 0) return value;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function resolveGitHubToken(
  explicitToken?: string,
  envDir?: string,
): string | undefined {
  const fromArg = (explicitToken ?? "").trim();
  if (fromArg.length > 0) return fromArg;

  const fromEnv = (process.env.GITHUB_TOKEN ?? "").trim();
  if (fromEnv.length > 0) return fromEnv;

  if (envDir) {
    for (const filename of ENV_FILE_CANDIDATES) {
      const found = readEnvKeyFromFile(join(envDir, filename), "GITHUB_TOKEN");
      if (found) return found;
    }
  }

  return undefined;
}

export function buildGitHubHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": GITHUB_USER_AGENT,
    "x-github-api-version": GITHUB_API_VERSION,
  };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  return headers;
}

export function buildGitHubRawUrl(fullName: string, ref: string, filePath: string): string {
  const encodedRef = ref
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const encodedPath = filePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `https://raw.githubusercontent.com/${fullName}/${encodedRef}/${encodedPath}`;
}

export function isRateLimitResponse(response: Response): boolean {
  if (response.status === 429) return true;
  if (response.status === 403) {
    const remaining = response.headers.get("x-ratelimit-remaining");
    const retryAfter = response.headers.get("retry-after");
    return remaining === "0" || retryAfter !== null;
  }
  return false;
}

export async function buildGitHubHttpError(
  response: Response,
  context: string,
): Promise<Error> {
  let detail = "";
  try {
    const payload: unknown = await response.json();
    if (
      typeof payload === "object" &&
      payload !== null &&
      "message" in payload &&
      typeof (payload as { message?: unknown }).message === "string"
    ) {
      detail = (payload as { message: string }).message;
    }
  } catch {
    detail = response.statusText || "";
  }

  if (isRateLimitResponse(response) || /rate limit/i.test(detail)) {
    const resetHeader = response.headers.get("x-ratelimit-reset");
    const resetHint =
      resetHeader && Number.isFinite(Number(resetHeader))
        ? ` (resets at ${new Date(Number(resetHeader) * 1000).toISOString()})`
        : "";
    return new Error(
      `GitHub API rate limit exceeded during ${context} (HTTP ${response.status})${resetHint}. Set GITHUB_TOKEN or pass --token to increase limits.`,
    );
  }

  if (response.status === 401) {
    return new Error(
      `GitHub API authentication failed during ${context} (HTTP 401). Check your GITHUB_TOKEN.`,
    );
  }

  const suffix = detail ? `: ${detail}` : "";
  return new Error(`GitHub API error during ${context} (HTTP ${response.status})${suffix}`);
}
