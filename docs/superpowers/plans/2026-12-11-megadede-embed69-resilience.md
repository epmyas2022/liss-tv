# Megadede / Embed69 Stream Resilience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate intermittent `Could not extract any playable HLS stream` failures in the shared Embed69 / Megadede resolver by hardening HLS manifest health checks, adding extractor timeouts, removing the broken SoloLatino `fetchFlare` fallback, propagating effective referers, and falling back to an extracted stream on transient-only health failures.

**Architecture:** Keep the sequential priority-ordered resolver in `strategies/_shared/embed69/vidurl.resolver.ts` and shared extractors in `strategies/_shared/extractors/`. Introduce a typed `StreamHealthResult` (`healthy | transient_failure | dead`) via `checkHlsManifestHealth` while preserving `verifyHlsManifestHealth` as a boolean wrapper for backwards compatibility with `pelis182` and existing tests.

**Tech Stack:** TypeScript (strict), Node.js native test runner (`node:test`, `node:assert/strict`), Next.js App Router (`strategies/_shared/`).

**Spec:** `docs/superpowers/specs/2026-12-11-megadede-embed69-resilience-design.md`

## Global Constraints

- TypeScript `strict` enabled; no `any` or `@ts-ignore`.
- Do not modify `StrategyGetUrl`, `utils/flaresolverr.ts`, or SoloLatino code.
- Keep `verifyHlsManifestHealth(m3u8Url, referer, fetchFn?) => Promise<boolean>` backwards compatible for `pelis182`, `pelismart`, `megadede`, and existing unit tests.
- Never return dead streams (`isDeadCdn`, `404`/`410`, `aviso.mp4`, non-HLS `200` HTML) as fallback.
- All unit tests must mock network calls (`fetchFn`) and must not hit real upstream servers.

## Review Focus

1. Earlier embed returns `transient_failure` and later embed is `healthy`: resolver must return the `healthy` stream, not the earlier unverified one (pinned in Task 3).
2. All embeds return `dead` (`404`, `aviso.mp4`, or `403` on all referers): resolver must throw `VidurlResolverError` with `code: "NO_STREAMS"`, never returning a dead stream (pinned in Task 3).
3. Stream returns `403` with initial embed `Referer`, then `200 #EXTM3U` with the stream's own origin `Referer`: must resolve as `healthy` and propagate `effectiveReferer` into both the proxy URL and `Url.headers.Referer` (pinned in Tasks 1 & 3).
4. Manifest returns `502`/`503` (or throws network error) on attempt 1 and `200 #EXTM3U` on attempt 2: `checkHlsManifestHealth` must retry once and return `healthy` (pinned in Task 1).
5. `StreamwishExtractor` hits blocked/dead primary and mirrors: must stop after `MAX_MIRROR_ATTEMPTS = 4` without calling `fetchFlare` (pinned in Task 2).

---

### Task 1: Tolerant HLS Manifest Health Check

**Files:**
- Modify: `strategies/_shared/extractors/health.ts`
- Modify: `strategies/_shared/extractors/index.ts`
- Test: `tests/strategies/_shared/vidurl.resolver.test.ts`

**Interfaces:**
- Consumes: `fetch` (injectable via `fetchFn?: typeof fetch`)
- Produces:
  - `export type StreamHealthStatus = "healthy" | "transient_failure" | "dead";`
  - `export interface StreamHealthResult { status: StreamHealthStatus; effectiveReferer?: string; reason?: string; }`
  - `export interface StreamHealthCheckOptions { timeoutMs?: number; retryDelayMs?: number; }`
  - `export type DetailedStreamHealthChecker = (m3u8Url: string, referer: string) => Promise<StreamHealthResult>;`
  - `export async function checkHlsManifestHealth(m3u8Url: string, referer: string, fetchFn?: typeof fetch, options?: StreamHealthCheckOptions): Promise<StreamHealthResult>`
  - `export async function verifyHlsManifestHealth(m3u8Url: string, referer: string, fetchFn?: typeof fetch): Promise<boolean>` (preserved signature)

- [ ] **Step 1: Write the failing tests in `tests/strategies/_shared/vidurl.resolver.test.ts`**

Add tests for `checkHlsManifestHealth` imported from `../../../strategies/_shared/extractors/health.ts`:

```ts
test("checkHlsManifestHealth retries once on transient 502/network error and classifies persistent transient errors", async () => {
  let calls = 0;
  const flakyFetch = (async () => {
    calls++;
    if (calls === 1) return new Response("Bad Gateway", { status: 502 });
    return new Response("#EXTM3U\n#EXT-X-VERSION:3\nseg.ts", { status: 200 });
  }) as typeof fetch;

  const recovered = await checkHlsManifestHealth(
    "https://cdn.example/master.m3u8",
    "https://host.example/",
    flakyFetch,
    { retryDelayMs: 0 },
  );
  assert.equal(recovered.status, "healthy");
  assert.equal(recovered.effectiveReferer, "https://host.example/");
  assert.equal(calls, 2);

  const alwaysTimeoutFetch = (async () => {
    throw new DOMException("Timed out", "TimeoutError");
  }) as typeof fetch;
  const transient = await checkHlsManifestHealth(
    "https://cdn.example/master.m3u8",
    "https://host.example/",
    alwaysTimeoutFetch,
    { retryDelayMs: 0 },
  );
  assert.equal(transient.status, "transient_failure");
});

test("checkHlsManifestHealth recovers from 403 by trying stream origin and no-referer, and marks 404/aviso as dead", async () => {
  const seenReferers: (string | undefined)[] = [];
  const refererPickFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const ref = (init?.headers as Record<string, string> | undefined)?.Referer;
    seenReferers.push(ref);
    if (ref === "https://cdn.stream-origin.example/") {
      return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nindex.m3u8", {
        status: 200,
      });
    }
    return new Response("Forbidden", { status: 403 });
  }) as typeof fetch;

  const res = await checkHlsManifestHealth(
    "https://cdn.stream-origin.example/hls/master.m3u8",
    "https://old-embed.example/",
    refererPickFetch,
    { retryDelayMs: 0 },
  );
  assert.equal(res.status, "healthy");
  assert.equal(res.effectiveReferer, "https://cdn.stream-origin.example/");
  assert.deepEqual(seenReferers, [
    "https://old-embed.example/",
    "https://cdn.stream-origin.example/",
  ]);

  const notFoundFetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;
  const dead404 = await checkHlsManifestHealth(
    "https://cdn.example/missing.m3u8",
    "https://host.example/",
    notFoundFetch,
    { retryDelayMs: 0 },
  );
  assert.equal(dead404.status, "dead");

  const avisoFetch = (async () =>
    new Response("#EXTM3U\nhttps://cdn.example/aviso.mp4", { status: 200 })) as typeof fetch;
  const deadAviso = await checkHlsManifestHealth(
    "https://cdn.example/aviso.m3u8",
    "https://host.example/",
    avisoFetch,
    { retryDelayMs: 0 },
  );
  assert.equal(deadAviso.status, "dead");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/vidurl.resolver.test.ts`
Expected: FAIL because `checkHlsManifestHealth` is not exported.

- [ ] **Step 3: Implement `checkHlsManifestHealth` and update `verifyHlsManifestHealth` in `strategies/_shared/extractors/health.ts` and re-export in `strategies/_shared/extractors/index.ts`**

- Set `MANIFEST_HEALTH_TIMEOUT_MS = 8_000` and `DEFAULT_RETRY_DELAY_MS = 300`.
- Build deduplicated referer candidates for `403` fallback: `[referer || undefined, streamOrigin, undefined]`.
- On the primary referer:
  - If response is `200` and body contains `#EXTM3U` or `#EXT-X-` (and not `aviso.mp4`), return `{ status: "healthy", effectiveReferer: referer }`.
  - If response is `404`, `410`, or `200` with `aviso.mp4` / non-HLS body, return `{ status: "dead", reason }`.
  - If response is `403`, try remaining referer candidates once each; if any returns valid HLS, return `{ status: "healthy", effectiveReferer: candidate ?? "" }`; if all return `403`/non-ok, return `{ status: "dead", reason: "http-403" }`.
  - If response is `429` or `>= 500`, or `fetchFn` throws (timeout/network), wait `retryDelayMs` and retry once; if still failing transiently, return `{ status: "transient_failure", reason }`.
- Implement `verifyHlsManifestHealth` as `(await checkHlsManifestHealth(m3u8Url, referer, fetchFn)).status === "healthy"`.
- Re-export `checkHlsManifestHealth`, `StreamHealthStatus`, `StreamHealthResult`, `StreamHealthCheckOptions`, `DetailedStreamHealthChecker` in `strategies/_shared/extractors/index.ts`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/vidurl.resolver.test.ts`
Expected: PASS (all existing and new tests green).

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/extractors/health.ts strategies/_shared/extractors/index.ts tests/strategies/_shared/vidurl.resolver.test.ts
git commit -m "feat(extractors): add tolerant HLS health check with 8s timeout, retry, and 403 referer fallback"
```

---

### Task 2: Extractor Timeouts, Mirror Cap, and Remove SoloLatino `fetchFlare` Fallback

**Files:**
- Modify: `strategies/_shared/extractors/voe.extractor.ts:91-115`
- Modify: `strategies/_shared/extractors/vidhide.extractor.ts:13-35`
- Modify: `strategies/_shared/extractors/streamwish.extractor.ts:1-160`
- Test: `tests/strategies/_shared/hoster-extractors.test.ts`

**Interfaces:**
- Consumes: `HosterExtractOptions`, `HosterExtractor`
- Produces: unchanged public signatures (`extractVoeM3u8`, `VoeExtractor`, `extractVidhideM3u8`, `VidhideExtractor`, `extractStreamwishM3u8`, `StreamwishExtractor`), with:
  - `VOE_FETCH_TIMEOUT_MS = 8_000` (`AbortSignal.timeout`)
  - `VIDHIDE_FETCH_TIMEOUT_MS = 8_000` (`AbortSignal.timeout`)
  - `MAX_MIRROR_ATTEMPTS = 4` in `streamwish.extractor.ts` and no `fetchFlare` import/call.

- [ ] **Step 1: Write the failing tests in `tests/strategies/_shared/hoster-extractors.test.ts`**

```ts
test("VoeExtractor and VidhideExtractor attach AbortSignal timeouts to fetch requests", async () => {
  let voeHasSignal = false;
  const voeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    voeHasSignal = init?.signal instanceof AbortSignal;
    return new Response("var s = { 'hls': 'https://cdn.voe.example/master.m3u8' };", {
      status: 200,
    });
  }) as typeof fetch;

  await new VoeExtractor().extract("https://voe.sx/e/sig1", { fetchFn: voeFetch });
  assert.equal(voeHasSignal, true);

  let vidhideHasSignal = false;
  const vidhideFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    vidhideHasSignal = init?.signal instanceof AbortSignal;
    return new Response('var links = { hls: "https://cdn.vidhide.example/master.m3u8" };', {
      status: 200,
    });
  }) as typeof fetch;

  await new VidhideExtractor().extract("https://morencius.com/embed/sig1", {
    fetchFn: vidhideFetch,
  });
  assert.equal(vidhideHasSignal, true);
});

test("StreamwishExtractor bounds mirror fallback attempts to 4 distinct mirrors", async () => {
  const triedHosts = new Set<string>();
  const deadFetch = (async (input: RequestInfo | URL) => {
    triedHosts.add(new URL(input.toString()).hostname);
    return new Response("blocked", { status: 403 });
  }) as typeof fetch;

  const result = await new StreamwishExtractor().extract("https://hglink.to/e/dead123", {
    referer: "https://megadede.mobi/",
    fetchFn: deadFetch,
  });

  assert.equal(result, null);
  // 1 primary host (hglink.to) + at most 4 mirrors = max 5 distinct hosts
  assert.ok(triedHosts.size <= 5, `Expected at most 5 hosts tried, got ${triedHosts.size}`);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/hoster-extractors.test.ts`
Expected: FAIL (`voeHasSignal` is `false`, `vidhideHasSignal` is `false`, and `triedHosts.size` is `10`).

- [ ] **Step 3: Update `voe.extractor.ts`, `vidhide.extractor.ts`, and `streamwish.extractor.ts`**

- In `strategies/_shared/extractors/voe.extractor.ts`: add `const VOE_FETCH_TIMEOUT_MS = 8_000;` and pass `signal: AbortSignal.timeout(VOE_FETCH_TIMEOUT_MS)` to `fetchImpl(embedUrl, { headers, signal: ... })`.
- In `strategies/_shared/extractors/vidhide.extractor.ts`: add `const VIDHIDE_FETCH_TIMEOUT_MS = 8_000;` and pass `signal: AbortSignal.timeout(VIDHIDE_FETCH_TIMEOUT_MS)` to `fetchImpl(embedUrl, { headers, signal: ... })`.
- In `strategies/_shared/extractors/streamwish.extractor.ts`:
  - Remove `import { fetchFlare } from "@/utils/flaresolverr";` and the `fetchFlare` fallback block in `fetchStreamwishPage`.
  - Add `const MAX_MIRROR_ATTEMPTS = 4;` and break out of the mirror loop once `mirrorsTried >= MAX_MIRROR_ATTEMPTS`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/hoster-extractors.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/extractors/voe.extractor.ts strategies/_shared/extractors/vidhide.extractor.ts strategies/_shared/extractors/streamwish.extractor.ts tests/strategies/_shared/hoster-extractors.test.ts
git commit -m "fix(extractors): add fetch timeouts to voe/vidhide, cap streamwish mirrors, drop SoloLatino flare fallback"
```

---

### Task 3: Transient Fallback, Effective Referer Propagation, and Diagnostic Summary in `vidurl.resolver.ts`

**Files:**
- Modify: `strategies/_shared/embed69/types.ts`
- Modify: `strategies/_shared/embed69/vidurl.resolver.ts`
- Test: `tests/strategies/_shared/vidurl.resolver.test.ts`

**Interfaces:**
- Consumes: `checkHlsManifestHealth`, `verifyHlsManifestHealth`, `DetailedStreamHealthChecker`, `StreamHealthResult` from `../extractors/index`
- Produces:
  - `ResolveVidurlOptions.checkStreamHealth?: DetailedStreamHealthChecker` (optional; existing `validateStream?: StreamHealthChecker` remains supported, and passing `verifyHlsManifestHealth` automatically uses `checkHlsManifestHealth`)
  - `resolveVidurlStreams(html: string, options: ResolveVidurlOptions): Promise<Url>`

- [ ] **Step 1: Write the failing tests in `tests/strategies/_shared/vidurl.resolver.test.ts`**

```ts
test("resolveVidurlStreams returns unverified fallback on transient_failure only, never on dead streams", async () => {
  const challenge = "c2";
  const salt = "s2";
  const linkA = encryptPayload("https://voe.sx/e/transient1", challenge, salt);
  const html = `const LINK_CHALLENGE='${challenge}'; const LINK_SALT='${salt}'; const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"voe",link:"${linkA}"}]}];`;

  const voeExtractor: HosterExtractor = {
    name: "voe",
    priority: 2,
    canHandle: (s) => s.toLowerCase().includes("voe"),
    async extract() {
      return "https://cdn.voe.example/hls/master.m3u8";
    },
  };

  const fallbackResult = await resolveVidurlStreams(html, {
    defaultReferer: "https://megadede.mobi/",
    extractors: [voeExtractor],
    checkStreamHealth: async () => ({ status: "transient_failure", reason: "timeout" }),
    logPrefix: "[Megadede]",
    sourceLabel: "/vidurl/tt1/",
  });
  assert.ok(
    fallbackResult.url?.includes(encodeURIComponent("https://cdn.voe.example/hls/master.m3u8")),
  );

  await assert.rejects(
    () =>
      resolveVidurlStreams(html, {
        defaultReferer: "https://megadede.mobi/",
        extractors: [voeExtractor],
        checkStreamHealth: async () => ({ status: "dead", reason: "http-404" }),
        logPrefix: "[Megadede]",
        sourceLabel: "/vidurl/tt1/",
      }),
    (err: unknown) => err instanceof VidurlResolverError && err.code === "NO_STREAMS",
  );
});

test("resolveVidurlStreams prefers later healthy stream over earlier transient_failure and propagates effectiveReferer", async () => {
  const challenge = "c3";
  const salt = "s3";
  const linkSlow = encryptPayload("https://streamwish.to/e/slow", challenge, salt);
  const linkGood = encryptPayload("https://voe.sx/e/good", challenge, salt);
  const html = `const LINK_CHALLENGE='${challenge}'; const LINK_SALT='${salt}'; const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"streamwish",link:"${linkSlow}"},{servername:"voe",link:"${linkGood}"}]}];`;

  const extractors: HosterExtractor[] = [
    {
      name: "streamwish",
      priority: 1,
      canHandle: (s) => s.includes("streamwish"),
      async extract() {
        return "https://cdn.slow.example/master.m3u8";
      },
    },
    {
      name: "voe",
      priority: 2,
      canHandle: (s) => s.includes("voe"),
      async extract() {
        return "https://cdn.good-origin.example/master.m3u8";
      },
    },
  ];

  const result = await resolveVidurlStreams(html, {
    defaultReferer: "https://megadede.mobi/",
    extractors,
    checkStreamHealth: async (m3u8Url) => {
      if (m3u8Url.includes("slow.example")) {
        return { status: "transient_failure", reason: "timeout" };
      }
      return {
        status: "healthy",
        effectiveReferer: "https://cdn.good-origin.example/",
      };
    },
    logPrefix: "[Megadede]",
    sourceLabel: "/vidurl/tt2/",
  });

  assert.ok(
    result.url?.includes(encodeURIComponent("https://cdn.good-origin.example/master.m3u8")),
  );
  assert.ok(
    result.url?.includes(encodeURIComponent("https://cdn.good-origin.example/")),
  );
  assert.equal(result.headers?.Referer, "https://cdn.good-origin.example/");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/vidurl.resolver.test.ts`
Expected: FAIL (type/property `checkStreamHealth` not recognized and fallback not returned).

- [ ] **Step 3: Update `strategies/_shared/embed69/types.ts` and `strategies/_shared/embed69/vidurl.resolver.ts`**

- In `strategies/_shared/embed69/types.ts`: import and re-export `DetailedStreamHealthChecker`, and add `checkStreamHealth?: DetailedStreamHealthChecker;` to `ResolveVidurlOptions`.
- In `strategies/_shared/embed69/vidurl.resolver.ts`:
  - Create helper `resolveHealthChecker(options: ResolveVidurlOptions): DetailedStreamHealthChecker`:
    - If `options.checkStreamHealth` is defined, return it.
    - If `options.validateStream === verifyHlsManifestHealth`, return `(m3u8Url, referer) => checkHlsManifestHealth(m3u8Url, referer, options.fetchFn)`.
    - If `options.validateStream` is a custom function, wrap it: `true` -> `{ status: "healthy" }`, `false` -> `{ status: "dead", reason: "custom-validator" }`.
    - Otherwise return `async () => ({ status: "healthy" })`.
  - Track `let unverifiedFallback: ResolvedStream | null = null;` and `const diagnostics: string[] = [];`.
  - For each embed:
    - Record short diagnostic entries (`${server}:no-extractor`, `${server}:dead-cdn`, `${server}:extract-null`, `${server}:healthy`, `${server}:${health.status}(${health.reason})`, `${server}:error`).
    - On `health.status === "healthy"`, push `{ m3u8Url, hosterReferer: health.effectiveReferer ?? hosterReferer }`.
    - On `health.status === "transient_failure"` and `!unverifiedFallback`, store `{ m3u8Url, hosterReferer }`.
  - After all language groups:
    - If `resolvedStreams.length === 0 && unverifiedFallback`, log a `console.warn` noting fallback use and push `unverifiedFallback` into `resolvedStreams`.
    - If still `resolvedStreams.length === 0`, log `${logPrefix} Resolution summary for ${sourceLabel}: ${diagnostics.join(", ")}` via `console.warn` before throwing `VidurlResolverError(..., "NO_STREAMS")`.

- [ ] **Step 4: Run full test suite and type-check/lint**

Run:
```bash
npm test
npx tsc --noEmit
npm run lint
```
Expected: All tests pass, zero TypeScript errors, zero ESLint errors.

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/embed69/types.ts strategies/_shared/embed69/vidurl.resolver.ts tests/strategies/_shared/vidurl.resolver.test.ts
git commit -m "feat(embed69): add transient fallback, effective referer propagation, and resolution diagnostics"
```
