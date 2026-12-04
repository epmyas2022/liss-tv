const GITHUB_USER_AGENT = "liss-tv-live-discover/1.0";
const GITHUB_API_VERSION = "2022-11-28";

export function resolveGitHubToken(explicitToken?: string): string | undefined {
  const candidate = (explicitToken ?? process.env.GITHUB_TOKEN ?? "").trim();
  return candidate.length > 0 ? candidate : undefined;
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
