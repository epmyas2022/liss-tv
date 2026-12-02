# Pelismart Provider & Shared Hoster/Embed69 Abstraction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Pelismart (`https://pelismart.mov`) as an isolated content provider in LissTV while extracting third-party video hoster extractors and Embed69 `/vidurl/` resolution into a provider-agnostic shared layer (`strategies/_shared/`) consumed by both `pelismart` and `megadede`.

**Architecture:** Extract `HosterExtractor` (`StreamwishExtractor`, `VoeExtractor`, `VidhideExtractor`), Dean Edwards unpacking, dead-CDN filtering, and Embed69 AES-256-CBC stream resolution into `strategies/_shared/` with injected `referer` and `fetchFn` (DIP/OCP/DRY). Refactor `strategies/megadede/` to consume `strategies/_shared/` with backwards-compatible exports, implement `strategies/pelismart/` (`client`, `GetAll`, `GetDetail`, `GetUrl`), wire `builder`/`factory`/`registry`/`ProviderSelector`, and add collision-safe provider resolution in `utils/navigation.ts`, `app/actions/movie.ts`, and `services/v1-catalog.service.ts`.

**Tech Stack:** TypeScript (`strict: true`), Next.js App Router, Cheerio, Node `crypto`, Node native test runner (`npm test` -> `node --import ./tests/register.mjs --test tests/**/*.test.ts tests/**/**/*.test.ts`), ESLint.

**Spec:** `docs/superpowers/specs/2026-12-02-pelismart-provider-design.md`

## Global Constraints

- Strict TypeScript (`strict: true`), zero `any`, zero `@ts-ignore`, zero empty `catch` blocks.
- Do not modify `MovieDriver`, `StrategyGetAllMovies`, `StrategyGetMovieDetails`, or `StrategyGetUrl` in `types/driver.ts`.
- Zero provider-to-provider imports (`strategies/pelismart/` and `strategies/megadede/` must never import from each other).
- Zero hardcoded provider domains inside `strategies/_shared/` (all referers come from caller options).
- Do not change `DEFAULT_PROVIDER` (`"megadede"` stays default; `"pelismart"` coexists).
- Preserve all existing Megadede tests and legacy Megadede Continue Watching link heuristics in `utils/navigation.ts`.
- All unit tests mock network calls (no live HTTP requests) and live at most 2 directories under `tests/` so `npm test` discovers them.
- Keep commits atomic using Conventional Commits without any AI attribution or `Co-Authored-By`.

## Review Focus

1. **VOE redirect loop (`window.location.href` pointing back to itself or chaining > 3 hops):** `VoeExtractor.extract` must bound recursion depth (`maxDepth = 3`) and return `null` instead of overflowing the stack (pinned in Task 1).
2. **Duplicate cards and episode hash fragments in Pelismart catalog links (e.g., `/anime/slug-tTlYph#s1-e1` appearing in both hero/carousel and grid):** `parsePelismartCatalog` must strip `#...` fragments before building `/serie/<slug>` and deduplicate items by normalized `link` (pinned in Task 4).
3. **Site-name fallback title (`"Pelismart"` / `"PELISMART: ..."`) or >10 genres breaking `CachedDriverDecorator`:** `parsePelismartDetail` must reject titles equal to `"pelismart"` (returning `undefined`) and cap `tags` at `MAX_TAGS = 4`, leaving `movieUrl` undefined (pinned in Task 5).
4. **Episode API returning `<iframe src="https://pelismart.mov/vidurl/...">` vs `data-url="/vidurl/..."` and anime-only `JAP` language groups:** `Pelismart GetUrl` must extract `/vidurl/` from both `iframe src` and `data-url` (preserving absolute or relative paths) and fall back cleanly from `"LAT"` to `"JAP"`/`"SUB"` without failing (pinned in Task 2 and Task 6).
5. **URL-heuristic hijacking on cookie-selected Pelismart titles with `-xxxxxx` suffix or `#s1-e1` hash across both Server Actions (`getMovieUrl`) and `/api/v1/detail` + `/api/v1/stream`:** explicit `liss_provider=pelismart` cookie and Pelismart SQLite cache entries must win over Megadede's legacy regex, while omitted-cookie legacy Megadede links still resolve to `"megadede"` (pinned in Task 7).

---

### Task 1: Shared Hoster Extractors (`strategies/_shared/extractors/`)

**Files:**
- Create: `strategies/_shared/extractors/types.ts`
- Create: `strategies/_shared/extractors/dean-edwards.ts`
- Create: `strategies/_shared/extractors/streamwish.extractor.ts`
- Create: `strategies/_shared/extractors/voe.extractor.ts`
- Create: `strategies/_shared/extractors/vidhide.extractor.ts`
- Create: `strategies/_shared/extractors/index.ts`
- Test: `tests/strategies/_shared/hoster-extractors.test.ts`

**Interfaces:**
- Consumes: `@/utils/flaresolverr` (`fetchFlare` fallback inside `StreamwishExtractor`)
- Produces:
  - `HosterExtractOptions`: `{ referer?: string; fetchFn?: typeof fetch }`
  - `HosterExtractor`: `{ readonly name: string; readonly priority: number; canHandle(serverName: string, embedUrl?: string): boolean; extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null> }`
  - `DEAD_CDNS: readonly string[]`, `isDeadCdn(url: string): boolean`, `unpackDeanEdwards(packedCode: string): string | null`, `extractM3u8FromUnpacked(unpacked: string, embedUrl: string): string | null`
  - `StreamwishExtractor`, `VoeExtractor`, `VidhideExtractor` classes + helper functions `extractStreamwishM3u8(embedUrl: string, optionsOrDepth?: HosterExtractOptions | number, depth?: number): Promise<string | null>`, `extractVoeM3u8(embedUrl: string, options?: HosterExtractOptions): Promise<string | null>`, `extractVidhideM3u8(embedUrl: string, options?: HosterExtractOptions): Promise<string | null>`
  - `DEFAULT_HOSTER_EXTRACTORS: readonly HosterExtractor[]`, `findHosterExtractor(serverName: string, embedUrl?: string, extractors?: readonly HosterExtractor[]): HosterExtractor | undefined`, `getHosterPriority(serverName: string, embedUrl?: string, extractors?: readonly HosterExtractor[]): number`

- [ ] **Step 1: Write the failing test in `tests/strategies/_shared/hoster-extractors.test.ts`**

```typescript
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  StreamwishExtractor,
  VidhideExtractor,
  VoeExtractor,
  findHosterExtractor,
  getHosterPriority,
} from "../../../strategies/_shared/extractors/index.ts";
import { isDeadCdn, unpackDeanEdwards } from "../../../strategies/_shared/extractors/dean-edwards.ts";

test("DEFAULT_HOSTER_EXTRACTORS enforces Streamwish (1) < VOE (2) < Vidhide (3) priority and matches hoster aliases", () => {
  assert.equal(getHosterPriority("streamwish"), 1);
  assert.equal(getHosterPriority("hanerix"), 1);
  assert.equal(getHosterPriority("voe"), 2);
  assert.equal(getHosterPriority("vidhide"), 3);
  assert.equal(getHosterPriority("unknown-host"), Number.MAX_SAFE_INTEGER);
  assert.equal(findHosterExtractor("hglink", "https://hglink.to/e/abc")?.name, "streamwish");
  assert.equal(findHosterExtractor("morencius", "https://morencius.com/embed/abc")?.name, "vidhide");
  assert.equal(DEFAULT_HOSTER_EXTRACTORS.length, 3);
});

test("VidhideExtractor injects caller referer instead of hardcoding any provider domain", async () => {
  let seenReferer: string | undefined;
  const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenReferer = (init?.headers as Record<string, string> | undefined)?.Referer;
    return new Response('var links = { hls: "https://cdn.example.com/hls/master.m3u8" };', { status: 200 });
  }) as typeof fetch;

  const extractor = new VidhideExtractor();
  const result = await extractor.extract("https://morencius.com/embed/abc", {
    referer: "https://pelismart.mov/",
    fetchFn: mockFetch,
  });

  assert.equal(result, "https://cdn.example.com/hls/master.m3u8");
  assert.equal(seenReferer, "https://pelismart.mov/");
});

test("VidhideExtractor omits Referer header when caller does not provide one and filters dead CDNs", async () => {
  let hasRefererHeader = false;
  const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers as Record<string, string> | undefined) ?? {};
    hasRefererHeader = "Referer" in headers;
    return new Response('var links = { hls: "https://clean.example.com/master.m3u8" };', { status: 200 });
  }) as typeof fetch;

  const extractor = new VidhideExtractor();
  const url = await extractor.extract("https://morencius.com/embed/no-ref", { fetchFn: mockFetch });
  assert.equal(url, "https://clean.example.com/master.m3u8");
  assert.equal(hasRefererHeader, false);
  assert.equal(isDeadCdn("https://sub.radiantgroveproduction.cfd/master.txt"), true);
  assert.equal(isDeadCdn("https://sub.riverstonelearninghub.sbs/master.txt"), true);
});

test("VoeExtractor injects caller referer and terminates cyclic window.location.href redirects safely", async () => {
  let calls = 0;
  let seenReferer: string | undefined;
  const loopFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    seenReferer = (init?.headers as Record<string, string> | undefined)?.Referer;
    return new Response('<script>window.location.href = "https://voe.sx/e/loop";</script>', { status: 200 });
  }) as typeof fetch;

  const extractor = new VoeExtractor();
  const result = await extractor.extract("https://voe.sx/e/loop", {
    referer: "https://pelismart.mov/",
    fetchFn: loopFetch,
  });

  assert.equal(result, null);
  assert.equal(seenReferer, "https://pelismart.mov/");
  assert.ok(calls <= 4, `Expected bounded redirect hops, got ${calls}`);
});

test("StreamwishExtractor uses injected referer candidate after origin/no-referer and recovers via alternate mirror", async () => {
  const seenReferers: (string | undefined)[] = [];
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input.toString();
    seenReferers.push((init?.headers as Record<string, string> | undefined)?.Referer);
    if (url.includes("hglink.to")) {
      return new Response('<div class="loading-container">Page is loading</div>', { status: 200 });
    }
    if (url.includes("hanerix.com")) {
      return new Response('var links = { hls: "https://cdn.hanerix.com/master.m3u8" };', { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const extractor = new StreamwishExtractor();
  const result = await extractor.extract("https://hglink.to/e/xyz", {
    referer: "https://pelismart.mov/",
    fetchFn: mockFetch,
  });

  assert.equal(result, "https://cdn.hanerix.com/master.m3u8");
  assert.ok(seenReferers.includes("https://pelismart.mov/"));
  assert.ok(!seenReferers.includes("https://megadede.mobi/"));
});

test("unpackDeanEdwards decodes standard P.A.C.K.E.R payload", () => {
  const packed = `eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0 1="2://3.4/5.6";',7,7,'var|u|https|cdn|test|master|m3u8'.split('|')))`;
  assert.equal(unpackDeanEdwards(packed), 'var u="https://cdn.test/master.m3u8";');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/hoster-extractors.test.ts`
Expected: FAIL with module not found (`strategies/_shared/extractors/index.ts`).

- [ ] **Step 3: Implement `strategies/_shared/extractors/` files**

- `strategies/_shared/extractors/types.ts`: export `HosterExtractOptions` and `HosterExtractor`.
- `strategies/_shared/extractors/dean-edwards.ts`: move pure `unpackDeanEdwards`, `DEAD_CDNS`, `isDeadCdn`, `extractM3u8FromUnpacked` from `strategies/megadede/extractors/vidhide.extractor.ts` with zero provider coupling.
- `strategies/_shared/extractors/vidhide.extractor.ts`: implement `VidhideExtractor` (`name = "vidhide"`, `priority = 3`, matches `vidhide`/`morencius`/`filelions`/`lion`) and `extractVidhideM3u8(embedUrl, options?)` using `options?.fetchFn ?? fetch` and setting `Referer` only when `options?.referer` is provided.
- `strategies/_shared/extractors/voe.extractor.ts`: implement `VoeExtractor` (`name = "voe"`, `priority = 2`, matches `voe`) and `extractVoeM3u8(embedUrl, options?, depth = 0)` with `MAX_REDIRECT_DEPTH = 3`, `options?.fetchFn ?? fetch`, and optional `options?.referer`.
- `strategies/_shared/extractors/streamwish.extractor.ts`: implement `StreamwishExtractor` (`name = "streamwish"`, `priority = 1`, matches `wish`/`swish`/`hglink`/`hanerix`) and `extractStreamwishM3u8(embedUrl, optionsOrDepth?, depth?)`. Deduplicate `refererCandidates` built from `[originReferer, undefined, options?.referer]` (never hardcode `megadede.mobi`), pass `fetchFn`, and skip FlareSolverr when a custom `fetchFn` fails or keep FlareSolverr fallback when using default `fetch`.
- `strategies/_shared/extractors/index.ts`: export all types/classes/helpers, `DEFAULT_HOSTER_EXTRACTORS`, `findHosterExtractor`, and `getHosterPriority`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/hoster-extractors.test.ts`
Expected: PASS (all 6 tests green).

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/extractors tests/strategies/_shared/hoster-extractors.test.ts
git commit -m "feat: add provider-agnostic shared hoster extractors"
```

---

### Task 2: Shared Embed69 `/vidurl/` Resolver (`strategies/_shared/embed69/`)

**Files:**
- Create: `strategies/_shared/embed69/types.ts`
- Create: `strategies/_shared/embed69/vidurl.resolver.ts`
- Test: `tests/strategies/_shared/vidurl.resolver.test.ts`

**Interfaces:**
- Consumes: `strategies/_shared/extractors/index.ts` (`DEFAULT_HOSTER_EXTRACTORS`, `findHosterExtractor`, `getHosterPriority`, `HosterExtractor`), `strategies/_shared/extractors/dean-edwards.ts` (`isDeadCdn`), `@/types/movie` (`Url`).
- Produces:
  - `Embed69Entry`: `{ servername: string; link: string; type?: string }`
  - `Embed69LanguageGroup`: `{ file_id?: number | string; video_language: string; sortedEmbeds: Embed69Entry[]; downloadEmbeds?: Embed69Entry[] }`
  - `ParsedVidurlPayload`: `{ challenge: string; salt: string; groups: Embed69LanguageGroup[] }`
  - `ResolveVidurlOptions`: `{ defaultReferer: string; preferredLanguage?: string; extractors?: readonly HosterExtractor[]; fetchFn?: typeof fetch; logPrefix?: string; sourceLabel?: string }`
  - `VidurlResolverError` (extends `Error`, optional `code: "MISSING_KEYS" | "MISSING_DATALINK" | "PARSE_ERROR" | "NO_STREAMS"`)
  - `decryptAesLink(encryptedBase64: string, challenge: string, salt: string): string`
  - `parseVidurlPayload(html: string, sourceLabel?: string, logPrefix?: string): ParsedVidurlPayload`
  - `formatM3u8ProxyUrl(rawUrl: string, hosterReferer: string): string`
  - `resolveVidurlStreams(html: string, options: ResolveVidurlOptions): Promise<Url>`

- [ ] **Step 1: Write the failing test in `tests/strategies/_shared/vidurl.resolver.test.ts`**

```typescript
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import {
  VidurlResolverError,
  decryptAesLink,
  formatM3u8ProxyUrl,
  parseVidurlPayload,
  resolveVidurlStreams,
} from "../../../strategies/_shared/embed69/vidurl.resolver.ts";
import type { HosterExtractor } from "../../../strategies/_shared/extractors/types.ts";

function encryptPayload(plainText: string, challenge: string, salt: string): string {
  const key = crypto.createHash("sha256").update(challenge + salt).digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([iv, cipher.update(plainText, "utf8"), cipher.final()]).toString("base64");
}

test("decryptAesLink and formatM3u8ProxyUrl preserve manifest flag for non-.m3u8 URLs", () => {
  const encrypted = encryptPayload("https://voe.sx/e/abc123", "chal1", "salt1");
  assert.equal(decryptAesLink(encrypted, "chal1", "salt1"), "https://voe.sx/e/abc123");
  assert.equal(
    formatM3u8ProxyUrl("https://cdn.example.com/master.m3u8", "https://voe.sx/"),
    `/api/video/m3u8?url=${encodeURIComponent("https://cdn.example.com/master.m3u8")}&referer=${encodeURIComponent("https://voe.sx/")}`,
  );
  assert.ok(
    formatM3u8ProxyUrl("https://cdn.example.com/master.txt", "https://morencius.com/").endsWith("&manifest=true"),
  );
});

test("resolveVidurlStreams uses injected custom HosterExtractors (OCP) and falls back from LAT to JAP", async () => {
  const challenge = "c123";
  const salt = "s456";
  const japPrimary = encryptPayload("https://custom-a.example/e/1", challenge, salt);
  const japBackup = encryptPayload("https://custom-b.example/e/2", challenge, salt);

  const html = `<script>
    const LINK_CHALLENGE = '${challenge}';
    const LINK_SALT = '${salt}';
    const dataLink = [
      {
        video_language: "JAP",
        sortedEmbeds: [
          { servername: "customB", link: "${japBackup}" },
          { servername: "customA", link: "${japPrimary}" }
        ]
      }
    ];
  </script>`;

  let seenReferer: string | undefined;
  const extractors: HosterExtractor[] = [
    {
      name: "customA",
      priority: 1,
      canHandle: (s) => s.toLowerCase().includes("customa"),
      async extract(_url, opts) {
        seenReferer = opts?.referer;
        return "https://cdn-a.example/master.m3u8";
      },
    },
    {
      name: "customB",
      priority: 2,
      canHandle: (s) => s.toLowerCase().includes("customb"),
      async extract() {
        return "https://cdn-b.example/master.txt";
      },
    },
  ];

  const result = await resolveVidurlStreams(html, {
    defaultReferer: "https://pelismart.mov/",
    preferredLanguage: "LAT",
    extractors,
    logPrefix: "[Pelismart]",
  });

  assert.equal(seenReferer, "https://pelismart.mov/");
  assert.ok(result.url?.includes(encodeURIComponent("https://cdn-a.example/master.m3u8")));
  assert.ok(result.fallbackUrl?.includes(encodeURIComponent("https://cdn-b.example/master.txt")));
  assert.ok(result.fallbackUrl?.includes("&manifest=true"));
  assert.equal(result.directSegments, false);
  assert.equal(result.headers?.Referer, "https://custom-a.example/");
});

test("parseVidurlPayload and resolveVidurlStreams throw classifyStreamError-compatible VidurlResolverError messages", async () => {
  assert.throws(
    () => parseVidurlPayload("<html>no keys</html>", "/vidurl/tt1/", "[Pelismart]"),
    (err: unknown) =>
      err instanceof VidurlResolverError &&
      err.code === "MISSING_KEYS" &&
      err.message.toLowerCase().includes("missing cryptographic keys"),
  );

  assert.throws(
    () => parseVidurlPayload("const LINK_CHALLENGE='a'; const LINK_SALT='b';", "/vidurl/tt1/", "[Pelismart]"),
    (err: unknown) =>
      err instanceof VidurlResolverError &&
      err.code === "MISSING_DATALINK" &&
      err.message.toLowerCase().includes("no datalink"),
  );

  const deadCipher = encryptPayload("https://x.radiantgroveproduction.cfd/e/1", "a", "b");
  const deadHtml = `const LINK_CHALLENGE='a'; const LINK_SALT='b'; const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"vidhide",link:"${deadCipher}"}]}];`;
  await assert.rejects(
    () => resolveVidurlStreams(deadHtml, { defaultReferer: "https://pelismart.mov/", logPrefix: "[Pelismart]" }),
    (err: unknown) =>
      err instanceof VidurlResolverError &&
      err.code === "NO_STREAMS" &&
      err.message.toLowerCase().includes("could not extract any playable hls stream"),
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/vidurl.resolver.test.ts`
Expected: FAIL with module not found (`strategies/_shared/embed69/vidurl.resolver.ts`).

- [ ] **Step 3: Implement `strategies/_shared/embed69/types.ts` and `strategies/_shared/embed69/vidurl.resolver.ts`**

- Implement `decryptAesLink`, `parseVidurlPayload` (matching `LINK_CHALLENGE`, `LINK_SALT`, and `dataLink` array with `JSON.parse` + JS object literal fallback), `formatM3u8ProxyUrl`, and `resolveVidurlStreams`.
- Language scoring: preferred language substring -> 3, `"LAT"` -> 2, all others -> 1.
- Embed sorting: `getHosterPriority(embed.servername || "", undefined, extractors)` ascending.
- Skip `isDeadCdn(decryptedUrl)` and `isDeadCdn(m3u8Url)`. Fall back to `options.defaultReferer` if `new URL(decryptedUrl)` throws.
- Ensure `VidurlResolverError` messages include the exact substrings expected by `classifyStreamError` in `services/v1-catalog.service.ts` (`"Missing cryptographic keys"`, `"No dataLink"`, `"Failed to parse dataLink"`, `"Could not extract any playable HLS stream"`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/vidurl.resolver.test.ts`
Expected: PASS (all 3 tests green).

- [ ] **Step 5: Commit**

```bash
git add strategies/_shared/embed69 tests/strategies/_shared/vidurl.resolver.test.ts
git commit -m "feat: add shared embed69 vidurl AES stream resolver"
```

---

### Task 3: Refactor `strategies/megadede/` to Consume `strategies/_shared/`

**Files:**
- Modify: `strategies/megadede/extractors/vidhide.extractor.ts`
- Modify: `strategies/megadede/extractors/streamwish.extractor.ts`
- Modify: `strategies/megadede/extractors/voe.extractor.ts`
- Modify: `strategies/megadede/get-url.operation.ts`
- Test (existing): `tests/strategies/megadede/vidhide.extractor.test.ts`, `tests/strategies/megadede/streamwish.extractor.test.ts`, `tests/strategies/megadede/voe.extractor.test.ts`, `tests/strategies/megadede/get-url.test.ts`

**Interfaces:**
- Consumes: `strategies/_shared/extractors/*`, `strategies/_shared/embed69/vidurl.resolver.ts`, `strategies/megadede/client.ts` (`MEGADEDE_BASE_URL`, `MegadedeError`, `megadedeFetch`).
- Produces (unchanged public surface for Megadede callers & tests):
  - `strategies/megadede/extractors/vidhide.extractor.ts`: re-exports `unpackDeanEdwards`, `isDeadCdn`, `extractM3u8FromUnpacked`, plus `extractVidhideM3u8(embedUrl)` defaulting `referer` to `${MEGADEDE_BASE_URL}/`.
  - `strategies/megadede/extractors/streamwish.extractor.ts`: `extractStreamwishM3u8(embedUrl, depth = 0)` delegating to shared extractor with `referer: ${MEGADEDE_BASE_URL}/`.
  - `strategies/megadede/extractors/voe.extractor.ts`: `extractVoeM3u8(embedUrl)` delegating to shared extractor with `referer: ${MEGADEDE_BASE_URL}/`.
  - `strategies/megadede/get-url.operation.ts`: re-exports `decryptAesLink` from `strategies/_shared/embed69/vidurl.resolver.ts`, keeps `GetUrl` implementing `StrategyGetUrl` using `resolveVidurlStreams` and wrapping `VidurlResolverError` in `MegadedeError`.

- [ ] **Step 1: Run existing Megadede tests as baseline**

Run: `node --import ./tests/register.mjs --test tests/strategies/megadede/*.test.ts`
Expected: PASS (baseline green).

- [ ] **Step 2: Replace duplicated extractor logic in `strategies/megadede/extractors/*.ts` with thin adapters delegating to `strategies/_shared/extractors/`**

Keep each file under ~20 lines, passing `referer: "${MEGADEDE_BASE_URL}/"` into the shared extractors so existing Megadede callers and unit tests require zero signature changes.

- [ ] **Step 3: Refactor `strategies/megadede/get-url.operation.ts` to delegate `/vidurl/` decryption and hoster resolution to `resolveVidurlStreams`**

Keep `resolveVidurlPath` unchanged for Megadede's HTML/API format, re-export `decryptAesLink`, and map `VidurlResolverError` to `MegadedeError`.

- [ ] **Step 4: Run all Megadede tests to verify zero regressions**

Run: `node --import ./tests/register.mjs --test tests/strategies/megadede/*.test.ts`
Expected: PASS (every existing Megadede test green).

- [ ] **Step 5: Commit**

```bash
git add strategies/megadede
git commit -m "refactor(megadede): delegate hoster extractors and vidurl resolver to shared layer"
```

---

### Task 4: Pelismart Client & `GetAll` Strategy

**Files:**
- Create: `strategies/pelismart/types.ts`
- Create: `strategies/pelismart/client.ts`
- Create: `strategies/pelismart/get-all.operation.ts`
- Test: `tests/strategies/pelismart/client.test.ts`
- Test: `tests/strategies/pelismart/get-all.test.ts`

**Interfaces:**
- Consumes: `@/types/movie` (`MediaItem`, `Movies`, `StrategyGetAllMovies`), `cheerio`.
- Produces:
  - `strategies/pelismart/types.ts`: `PelismartEpisodeApiResponse`, `PelismartDetailContext` (`{ provider: "pelismart"; slug: string; vidurl?: string; upstreamType?: "pelicula" | "serie" | "anime"; season?: number; episode?: number }`)
  - `strategies/pelismart/client.ts`: `PELISMART_BASE_URL = "https://pelismart.mov"`, `PelismartError` (`readonly status?: number`), `pelismartFetch(endpointOrUrl: string, options?: RequestInit, fetchFn?: typeof fetch): Promise<Response>`
  - `strategies/pelismart/get-all.operation.ts`: `parsePelismartCatalog(html: string, currentPage?: number): Movies`, `GetAll` (constructor `(fetchFn?: typeof fetch)`) implementing `StrategyGetAllMovies`.

- [ ] **Step 1: Write the failing tests in `tests/strategies/pelismart/client.test.ts` and `tests/strategies/pelismart/get-all.test.ts`**

`tests/strategies/pelismart/client.test.ts`:
```typescript
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PELISMART_BASE_URL,
  PelismartError,
  pelismartFetch,
} from "../../../strategies/pelismart/client.ts";

test("pelismartFetch resolves relative endpoints with Pelismart headers", async () => {
  let seenUrl = "";
  let seenHeaders: Record<string, string> = {};
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seenUrl = input.toString();
    seenHeaders = (init?.headers as Record<string, string>) ?? {};
    return new Response("<html>ok</html>", { status: 200 });
  }) as typeof fetch;

  const res = await pelismartFetch("/peliculas?page=2", {}, mockFetch);
  assert.equal(res.status, 200);
  assert.equal(seenUrl, `${PELISMART_BASE_URL}/peliculas?page=2`);
  assert.equal(seenHeaders.Referer, `${PELISMART_BASE_URL}/`);
  assert.ok(seenHeaders["User-Agent"]?.includes("Mozilla/5.0"));
});

test("pelismartFetch throws PelismartError with status on non-OK response", async () => {
  const mockFetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;
  await assert.rejects(
    () => pelismartFetch("/pelicula/missing", {}, mockFetch),
    (err: unknown) => err instanceof PelismartError && err.status === 404,
  );
});
```

`tests/strategies/pelismart/get-all.test.ts`:
```typescript
import { test } from "node:test";
import assert from "node:assert/strict";
import { GetAll, parsePelismartCatalog } from "../../../strategies/pelismart/get-all.operation.ts";

const SAMPLE_CATALOG_HTML = `
<div class="card">
  <div class="card__cover">
    <a href="/pelicula/bob-esponja-feliz-navidad-sr-p-2Pbe1U">
      <img src="https://image.tmdb.org/t/p/w200/poster1.jpg" alt="Bob Esponja" />
      <div class="card__info-movies">
        <span class="quality">Película</span>
        <span class="year">2026</span>
      </div>
      <span class="card__rate">7</span>
    </a>
  </div>
  <div class="card__content">
    <h3 class="card__title"><a href="/pelicula/bob-esponja-feliz-navidad-sr-p-2Pbe1U">Bob Esponja</a></h3>
  </div>
</div>
<div class="card">
  <div class="card__cover">
    <a href="/pelicula/bob-esponja-feliz-navidad-sr-p-2Pbe1U">
      <img src="https://image.tmdb.org/t/p/w200/poster1.jpg" alt="Bob Esponja" />
    </a>
  </div>
  <div class="card__content">
    <h3 class="card__title"><a href="/pelicula/bob-esponja-feliz-navidad-sr-p-2Pbe1U">Bob Esponja</a></h3>
  </div>
</div>
<div class="card">
  <div class="card__cover">
    <a href="https://pelismart.mov/anime/uruwashi-no-yoi-no-tsuki-tTlYph#s1-e1">
      <img data-src="//image.tmdb.org/t/p/w200/anime1.jpg" alt="In the Clear Moonlit Dusk" />
      <div class="card__info-movies">
        <span class="quality">Anime</span>
        <span class="year">2026</span>
      </div>
      <span class="card__rate">8.5</span>
    </a>
  </div>
  <div class="card__content">
    <h3 class="card__title"><a href="https://pelismart.mov/anime/uruwashi-no-yoi-no-tsuki-tTlYph#s1-e1">In the Clear Moonlit Dusk</a></h3>
  </div>
</div>
<ul class="catalog__paginator">
  <li class="active"><a href="/peliculas?page=1">1</a></li>
  <li><a href="/peliculas?page=2">2</a></li>
  <li><a href="/peliculas?page=3">3</a></li>
  <li><a href="/peliculas?page=2"><svg></svg></a></li>
</ul>
`;

test("parsePelismartCatalog parses cards, strips anime hash fragments, deduplicates links, and computes pagination", () => {
  const result = parsePelismartCatalog(SAMPLE_CATALOG_HTML, 1);

  assert.equal(result.movies.length, 2);
  assert.deepEqual(result.movies[0], {
    id: "bob-esponja-feliz-navidad-sr-p-2Pbe1U",
    link: "/pelicula/bob-esponja-feliz-navidad-sr-p-2Pbe1U",
    title: "Bob Esponja",
    image: "https://image.tmdb.org/t/p/w200/poster1.jpg",
    year: "2026",
    rating: "7",
    type: "movie",
    provider: "pelismart",
    context: {
      provider: "pelismart",
      slug: "bob-esponja-feliz-navidad-sr-p-2Pbe1U",
    },
  });
  assert.equal(result.movies[1].link, "/serie/uruwashi-no-yoi-no-tsuki-tTlYph");
  assert.equal(result.movies[1].type, "serie");
  assert.equal(result.movies[1].image, "https://image.tmdb.org/t/p/w200/anime1.jpg");
  assert.deepEqual(result.movies[1].context, {
    provider: "pelismart",
    slug: "uruwashi-no-yoi-no-tsuki-tTlYph",
    upstreamType: "anime",
  });
  assert.equal(result.lastPageNumber, 3);
  assert.equal(result.hasMore, true);
});

test("GetAll routes search, series, animes, genre slug, and default movies endpoints", async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(input.toString());
    return new Response(SAMPLE_CATALOG_HTML, { status: 200 });
  }) as typeof fetch;

  const op = new GetAll(mockFetch);
  await op.operation(undefined, undefined, 2);
  await op.operation(undefined, "series", 1);
  await op.operation(undefined, "animes", 3);
  await op.operation(undefined, "generos/dorama", 1);
  await op.operation("batman", "series", 2);

  assert.deepEqual(seenUrls, [
    "https://pelismart.mov/peliculas?page=2",
    "https://pelismart.mov/series?page=1",
    "https://pelismart.mov/animes?page=3",
    "https://pelismart.mov/generos/dorama?page=1",
    "https://pelismart.mov/search?s=batman&page=2",
  ]);
});

test("GetAll returns empty catalog on empty search results and undefined on upstream failure", async () => {
  const emptyOp = new GetAll((async () => new Response("<main></main>", { status: 200 })) as typeof fetch);
  const emptyRes = await emptyOp.operation("zzzzz", undefined, 1);
  assert.deepEqual(emptyRes, { movies: [], lastPageNumber: 1, hasMore: false });

  const failOp = new GetAll((async () => new Response("Error", { status: 503 })) as typeof fetch);
  const failRes = await failOp.operation(undefined, undefined, 1);
  assert.equal(failRes, undefined);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --import ./tests/register.mjs --test tests/strategies/pelismart/client.test.ts tests/strategies/pelismart/get-all.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `strategies/pelismart/types.ts`, `client.ts`, and `get-all.operation.ts`**

- Follow Section 6.3 of the spec: parse `.card` items, normalize `/anime/<slug>#sN-eM` -> `/serie/<slug>` with `upstreamType: "anime"`, deduplicate by normalized `link`, stamp `provider: "pelismart"` and `context`, parse `.catalog__paginator a[href]` for `lastPageNumber` and `hasMore`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/strategies/pelismart/client.test.ts tests/strategies/pelismart/get-all.test.ts`
Expected: PASS (all 5 tests green).

- [ ] **Step 5: Commit**

```bash
git add strategies/pelismart/types.ts strategies/pelismart/client.ts strategies/pelismart/get-all.operation.ts tests/strategies/pelismart/client.test.ts tests/strategies/pelismart/get-all.test.ts
git commit -m "feat(pelismart): add HTTP client and GetAll catalog strategy"
```

---

### Task 5: Pelismart `GetDetail` Strategy

**Files:**
- Create: `strategies/pelismart/get-detail.operation.ts`
- Test: `tests/strategies/pelismart/get-detail.test.ts`

**Interfaces:**
- Consumes: `strategies/pelismart/client.ts` (`pelismartFetch`), `strategies/pelismart/types.ts`, `@/types/movie` (`Episode`, `Season`, `StoredMovie`, `StrategyGetMovieDetails`), `cheerio`.
- Produces:
  - `parsePelismartDetail(html: string, link: string): Omit<StoredMovie, "link" | "updatedAt"> | undefined`
  - `GetDetail` (constructor `(fetchFn?: typeof fetch)`) implementing `StrategyGetMovieDetails`.

- [ ] **Step 1: Write the failing test in `tests/strategies/pelismart/get-detail.test.ts`**

```typescript
import { test } from "node:test";
import assert from "node:assert/strict";
import { GetDetail, parsePelismartDetail } from "../../../strategies/pelismart/get-detail.operation.ts";

const MOVIE_HTML = `
<section class="section single" id="item-context" data-type="pelicula" data-slug="super-mario-bros-la-pelicula">
  <div class="backdrop"><img src="https://image.tmdb.org/t/p/w200/bg.jpg" /></div>
  <div class="details__cover"><figure><img src="https://image.tmdb.org/t/p/w300/poster.jpg" /></figure></div>
  <div class="details__title"><h1>Super Mario Bros: La pelicula</h1><small>(2023)</small></div>
  <span class="rating-badge">8</span>
  <div class="details__text"><h2 class="details__text-content">Dos hermanos fontaneros de Brooklyn.</h2></div>
  <ul class="details__list">
    <li><span class="title">Género:</span>
      <a href="/generos/animacion">Animación</a>,
      <a href="/generos/aventura">Aventura</a>,
      <a href="/generos/familia">Familia</a>,
      <a href="/generos/fantasia">Fantasía</a>,
      <a href="/generos/comedia">Comedia</a>
    </li>
    <li><span class="title">Año:</span> <a href="/year/2023">2023</a></li>
  </ul>
  <button class="server-btn active" data-url="https://pelismart.mov/vidurl/tt6718170/" type="button">Embed69</button>
</section>
`;

const SERIE_HTML = `
<section class="section single" id="item-context" data-type="anime" data-slug="uruwashi-no-yoi-no-tsuki-tTlYph">
  <div class="details__cover"><figure><img src="https://image.tmdb.org/t/p/w300/anime.jpg" /></figure></div>
  <div class="details__title"><h1>In the Clear Moonlit Dusk</h1><small>(2026)</small></div>
  <span class="rating-badge">8.4</span>
  <div class="details__text"><h2 class="details__text-content">Sinopsis anime.</h2></div>
  <div class="episodios-todos" id="season-1">
    <ul>
      <li>
        <aside class="epi_desc"><div>Episodio Uno</div><small>Episodio 1 - Temporada 1</small></aside>
        <a href="#s1-e1" data-season="1" data-episode="1" class="lnka episode-link" aria-label="Episodio Uno - Temporada 1"></a>
      </li>
    </ul>
  </div>
  <div class="episodios-todos d-none" id="season-2">
    <ul>
      <li>
        <aside class="epi_desc"><div></div><small>Episodio 1 - Temporada 2</small></aside>
        <a href="#s2-e1" data-season="2" data-episode="1" class="lnka episode-link" aria-label="Inicio T2 - Temporada 2"></a>
      </li>
    </ul>
  </div>
</section>
`;

test("parsePelismartDetail extracts movie metadata, upgrades TMDB backdrop, caps tags at 4, and stores vidurl in context", () => {
  const detail = parsePelismartDetail(MOVIE_HTML, "/pelicula/super-mario-bros-la-pelicula");
  assert.ok(detail);
  assert.equal(detail.title, "Super Mario Bros: La pelicula");
  assert.equal(detail.year, "2023");
  assert.equal(detail.rating, "8");
  assert.equal(detail.image, "https://image.tmdb.org/t/p/w300/poster.jpg");
  assert.equal(detail.backgroundImage, "https://image.tmdb.org/t/p/original/bg.jpg");
  assert.deepEqual(detail.tags, ["Animación", "Aventura", "Familia", "Fantasía"]);
  assert.equal(detail.type, "movie");
  assert.equal(detail.provider, "pelismart");
  assert.equal(detail.movieUrl, undefined);
  assert.deepEqual(detail.context, {
    provider: "pelismart",
    slug: "super-mario-bros-la-pelicula",
    vidurl: "https://pelismart.mov/vidurl/tt6718170/",
  });
});

test("parsePelismartDetail rejects empty or site-name title to protect CachedDriverDecorator", () => {
  const siteTitleHtml = `<div class="details__title"><h1>Pelismart</h1></div>`;
  assert.equal(parsePelismartDetail(siteTitleHtml, "/pelicula/broken"), undefined);
});

test("GetDetail falls back from /serie/<slug> to /anime/<slug> and parses multi-season episodes", async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    seenUrls.push(url);
    if (url.includes("/serie/uruwashi-no-yoi-no-tsuki-tTlYph")) {
      return new Response("Not Found", { status: 404 });
    }
    return new Response(SERIE_HTML, { status: 200 });
  }) as typeof fetch;

  const op = new GetDetail(mockFetch);
  const detail = await op.operation("/serie/uruwashi-no-yoi-no-tsuki-tTlYph");

  assert.ok(detail);
  assert.deepEqual(seenUrls, [
    "https://pelismart.mov/serie/uruwashi-no-yoi-no-tsuki-tTlYph",
    "https://pelismart.mov/anime/uruwashi-no-yoi-no-tsuki-tTlYph",
  ]);
  assert.equal(detail.type, "serie");
  assert.equal(detail.backgroundImage, "https://image.tmdb.org/t/p/original/anime.jpg");
  assert.equal(detail.episodes?.length, 2);
  assert.equal(detail.episodes?.[0].season, "1");
  assert.equal(detail.episodes?.[0].episodes[0].link, "/serie/uruwashi-no-yoi-no-tsuki-tTlYph#s1-e1");
  assert.equal(detail.episodes?.[0].episodes[0].title, "Episodio Uno");
  assert.deepEqual(detail.episodes?.[0].episodes[0].context, {
    season: 1,
    episode: 1,
    slug: "uruwashi-no-yoi-no-tsuki-tTlYph",
    provider: "pelismart",
    upstreamType: "anime",
  });
  assert.equal(detail.episodes?.[1].episodes[0].title, "Inicio T2");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/pelismart/get-detail.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `strategies/pelismart/get-detail.operation.ts`**

- Follow Section 6.4 of the spec: cap `tags` at `MAX_TAGS = 4`, upgrade TMDB `/t/p/w\d+/` to `/t/p/original/` for `backgroundImage`, reject empty or `"pelismart"` titles, leave `movieUrl` undefined, store movie `/vidurl/` in `context.vidurl`, extract `.episodios-todos` seasons/episodes with `aria-label` title fallback, and implement `/serie/` -> `/anime/` fallback in `GetDetail.operation`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/pelismart/get-detail.test.ts`
Expected: PASS (all 3 tests green).

- [ ] **Step 5: Commit**

```bash
git add strategies/pelismart/get-detail.operation.ts tests/strategies/pelismart/get-detail.test.ts
git commit -m "feat(pelismart): add GetDetail strategy with anime fallback and context vidurl"
```

---

### Task 6: Pelismart `GetUrl` Strategy

**Files:**
- Create: `strategies/pelismart/get-url.operation.ts`
- Test: `tests/strategies/pelismart/get-url.test.ts`

**Interfaces:**
- Consumes: `strategies/pelismart/client.ts` (`PELISMART_BASE_URL`, `PelismartError`, `pelismartFetch`), `strategies/pelismart/types.ts` (`PelismartEpisodeApiResponse`), `strategies/_shared/embed69/vidurl.resolver.ts` (`VidurlResolverError`, `resolveVidurlStreams`), `strategies/_shared/extractors/index.ts` (`DEFAULT_HOSTER_EXTRACTORS`, `HosterExtractor`), `@/types/movie` (`GetUrlOptions`, `StrategyGetUrl`, `Url`).
- Produces:
  - `extractVidurlFromHtml(html: string): string | null`
  - `PelismartGetUrlDeps`: `{ fetchFn?: typeof fetch; extractors?: readonly HosterExtractor[] }`
  - `GetUrl` (constructor `(deps?: PelismartGetUrlDeps)`) implementing `StrategyGetUrl`.

- [ ] **Step 1: Write the failing test in `tests/strategies/pelismart/get-url.test.ts`**

```typescript
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import {
  GetUrl,
  extractVidurlFromHtml,
} from "../../../strategies/pelismart/get-url.operation.ts";
import { PelismartError } from "../../../strategies/pelismart/client.ts";

function encryptPayload(plainText: string, challenge: string, salt: string): string {
  const key = crypto.createHash("sha256").update(challenge + salt).digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([iv, cipher.update(plainText, "utf8"), cipher.final()]).toString("base64");
}

test("extractVidurlFromHtml extracts absolute and relative /vidurl/ from data-url, iframe src, and changeServer", () => {
  assert.equal(
    extractVidurlFromHtml('<button data-url="https://pelismart.mov/vidurl/tt6718170/">Embed69</button>'),
    "https://pelismart.mov/vidurl/tt6718170/",
  );
  assert.equal(
    extractVidurlFromHtml('<iframe src="https://pelismart.mov/vidurl/tt2861424-1x01/" allowfullscreen></iframe>'),
    "https://pelismart.mov/vidurl/tt2861424-1x01/",
  );
  assert.equal(
    extractVidurlFromHtml(`<button onclick="changeServer('/vidurl/tt999/')">Embed</button>`),
    "/vidurl/tt999/",
  );
});

test("GetUrl uses detailContext.vidurl fast path for movies without re-fetching movie HTML", async () => {
  const challenge = "chal";
  const salt = "salt";
  const voeCipher = encryptPayload("https://voe.sx/e/mario1", challenge, salt);
  const requestedUrls: string[] = [];

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    requestedUrls.push(url);
    if (url.includes("/vidurl/tt6718170/")) {
      return new Response(
        `const LINK_CHALLENGE='${challenge}';const LINK_SALT='${salt}';const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"voe",link:"${voeCipher}"}]}];`,
        { status: 200 },
      );
    }
    if (url.includes("voe.sx")) {
      return new Response('{"hls":"https://cdn.voe.sx/mario/master.m3u8"}', { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const op = new GetUrl({ fetchFn: mockFetch });
  const result = await op.operation("/pelicula/super-mario-bros-la-pelicula", {
    detailContext: { provider: "pelismart", vidurl: "https://pelismart.mov/vidurl/tt6718170/" },
  });

  assert.ok(result.url?.includes(encodeURIComponent("https://cdn.voe.sx/mario/master.m3u8")));
  assert.equal(result.directSegments, false);
  assert.ok(!requestedUrls.some((u) => u.includes("/pelicula/super-mario-bros-la-pelicula")));
});

test("GetUrl resolves series/anime episodes from /api/episodio/ iframe HTML with serie->anime fallback", async () => {
  const challenge = "chal";
  const salt = "salt";
  const voeCipher = encryptPayload("https://voe.sx/e/ep1", challenge, salt);
  const requestedUrls: string[] = [];

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    requestedUrls.push(url);
    if (url.includes("/api/episodio/serie/uruwashi/1/1")) {
      return new Response("Not found", { status: 404 });
    }
    if (url.includes("/api/episodio/anime/uruwashi/1/1")) {
      return new Response(
        JSON.stringify({
          success: true,
          html: '<div class="player-frame"><iframe src="https://pelismart.mov/vidurl/tt37246098-1x01/"></iframe></div>',
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/vidurl/tt37246098-1x01/")) {
      return new Response(
        `const LINK_CHALLENGE='${challenge}';const LINK_SALT='${salt}';const dataLink=[{video_language:"JAP",sortedEmbeds:[{servername:"voe",link:"${voeCipher}"}]}];`,
        { status: 200 },
      );
    }
    if (url.includes("voe.sx")) {
      return new Response('{"hls":"https://cdn.voe.sx/anime/master.m3u8"}', { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const op = new GetUrl({ fetchFn: mockFetch });
  const result = await op.operation("/serie/uruwashi#s1-e1");

  assert.ok(result.url?.includes(encodeURIComponent("https://cdn.voe.sx/anime/master.m3u8")));
  assert.ok(requestedUrls.includes("https://pelismart.mov/api/episodio/serie/uruwashi/1/1"));
  assert.ok(requestedUrls.includes("https://pelismart.mov/api/episodio/anime/uruwashi/1/1"));
});

test("GetUrl falls back to movie HTML fetch when vidurl is absent and throws PelismartError if missing", async () => {
  const failOp = new GetUrl({
    fetchFn: (async () => new Response("<html>no player</html>", { status: 200 })) as typeof fetch,
  });

  await assert.rejects(
    () => failOp.operation("/pelicula/no-player"),
    (err: unknown) =>
      err instanceof PelismartError &&
      err.message.toLowerCase().includes("unable to locate /vidurl/"),
  );
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/strategies/pelismart/get-url.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `strategies/pelismart/get-url.operation.ts`**

- Follow Section 6.5 of the spec: `extractVidurlFromHtml`, precedence (direct `/vidurl/` path -> movie `detailContext.vidurl` fast path -> episode `/api/episodio/{kind}/{slug}/{s}/{e}` with `serie`/`anime` fallback -> movie HTML fetch), delegate to `resolveVidurlStreams` with `defaultReferer: "${PELISMART_BASE_URL}/"`, `logPrefix: "[Pelismart]"`, and rethrow `VidurlResolverError` wrapped in `PelismartError`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/strategies/pelismart/get-url.test.ts`
Expected: PASS (all 4 tests green).

- [ ] **Step 5: Commit**

```bash
git add strategies/pelismart/get-url.operation.ts tests/strategies/pelismart/get-url.test.ts
git commit -m "feat(pelismart): add GetUrl strategy delegating to shared embed69 resolver"
```

---

### Task 7: Builder, Factory, Registry, `ProviderSelector` & Provider-Collision Protection

**Files:**
- Create: `builder/pelismart.build.ts`
- Modify: `builder/factory.ts:1-63`
- Modify: `drivers/registry.ts:10-37`
- Modify: `components/ui/ProviderSelector.tsx:92-121`
- Modify: `utils/navigation.ts:6-50`
- Modify: `app/actions/movie.ts:63-91`
- Modify: `services/v1-catalog.service.ts:359-388,500-548`
- Test: `tests/drivers/pelismart-registry.test.ts`

**Interfaces:**
- Consumes: `strategies/pelismart/{get-all,get-detail,get-url}.operation.ts`, `strategies/context.ts` (`MovieContext`), `@/types/movie` (`MovieBuilder`).
- Produces:
  - `PelismartMovieBuilder` (`id = "pelismart"`, `name = "Pelismart"`)
  - `MovieContextFactory.createPelismartContext()` and `MovieContextFactory.driver("pelismart")`
  - `DriverRegistry` entry `"pelismart"` wrapped in `CachedDriverDecorator`
  - Collision-safe resolution in `inferProviderFromLink`, `getMovieUrl`, `getDetailPayload`, and `getStreamPayload`.

- [ ] **Step 1: Write the failing test in `tests/drivers/pelismart-registry.test.ts`**

```typescript
import { test } from "node:test";
import assert from "node:assert/strict";
import { MovieContextFactory } from "../../builder/factory.ts";
import { DriverRegistry } from "../../drivers/registry.ts";
import { inferProviderFromLink } from "../../utils/navigation.ts";
import { getDetailPayload, getStreamPayload } from "../../services/v1-catalog.service.ts";
import type { MovieDriver } from "../../types/movie.ts";

test("MovieContextFactory and DriverRegistry register pelismart wrapped in cache decorator", () => {
  const ctx = MovieContextFactory.driver("pelismart");
  assert.equal(ctx.id, "pelismart");
  assert.equal(ctx.name, "Pelismart");

  const driver = DriverRegistry.getDriver("pelismart");
  assert.equal(driver.id, "pelismart");
  assert.equal(driver.name, "Pelismart");
  assert.ok(DriverRegistry.getAvailableProviders().some((p) => p.id === "pelismart"));
});

test("inferProviderFromLink recognizes pelismart URLs and context without breaking legacy megadede links", () => {
  assert.equal(inferProviderFromLink("https://pelismart.mov/pelicula/bob-esponja-2Pbe1U"), "pelismart");
  assert.equal(inferProviderFromLink("https://pelismart.mov/vidurl/tt6718170/"), "pelismart");
  assert.equal(
    inferProviderFromLink("/pelicula/bob-esponja-2Pbe1U", { provider: "pelismart" }),
    "pelismart",
  );
  // Legacy Megadede heuristics remain intact when uncontextualized
  assert.equal(inferProviderFromLink("/pelicula/la-desaparicion-3F2cYW"), "megadede");
  assert.equal(inferProviderFromLink("/serie/drake-y-josh#s3-e7"), "megadede");
});

test("v1 getDetailPayload and getStreamPayload respect explicit pelismart cookie over Megadede legacy suffix regex", async () => {
  const providers = [
    { id: "megadede", name: "Megadede" },
    { id: "pelismart", name: "Pelismart" },
  ];

  let detailCalledProvider = "";
  let streamCalledProvider = "";
  const makeDriver = (id: string): MovieDriver => ({
    id,
    name: id,
    async getAll() {
      return undefined;
    },
    async getDetail() {
      detailCalledProvider = id;
      return { title: "Bob Esponja", provider: id };
    },
    async getUrl() {
      streamCalledProvider = id;
      return { url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2Fm.m3u8" };
    },
  });

  // Explicit cookieProvider="pelismart" must beat Megadede's -2Pbe1U suffix heuristic
  const detail = await getDetailPayload(
    { link: "/pelicula/bob-esponja-2Pbe1U", cookieProvider: "pelismart" },
    {
      getAvailableProviders: () => providers,
      resolveDriver: (id = "megadede") => makeDriver(id),
      findProviderByLink: () => undefined,
    },
  );
  assert.equal(detailCalledProvider, "pelismart");
  assert.equal(detail.provider, "pelismart");

  // getStreamPayload checks getStored(cookieProvider, link) before getAnyStored / inferProvider
  const stream = await getStreamPayload(
    { link: "/serie/rick-and-morty#s1-e1", cookieProvider: "pelismart" },
    {
      getAvailableProviders: () => providers,
      resolveDriver: (id = "megadede") => makeDriver(id),
      getStored: (provider, _link) =>
        provider === "pelismart"
          ? { link: "/serie/rick-and-morty#s1-e1", updatedAt: new Date().toISOString(), provider: "pelismart" }
          : undefined,
      getAnyStored: () => ({
        link: "/serie/rick-and-morty#s1-e1",
        updatedAt: new Date().toISOString(),
        provider: "megadede",
      }),
      streamAttempts: 1,
      streamRetryDelayMs: 0,
    },
  );
  assert.equal(streamCalledProvider, "pelismart");
  assert.ok(stream.url);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/drivers/pelismart-registry.test.ts`
Expected: FAIL (missing `pelismart` in factory/registry and collision in v1 service).

- [ ] **Step 3: Wire builder, factory, registry, `ProviderSelector`, and collision fixes**

- Create `builder/pelismart.build.ts` mirroring `builder/cinecalidad.build.ts` (`id = "pelismart"`, `name = "Pelismart"`).
- Update `builder/factory.ts` (`providers`, `createPelismartContext()`, `driver()` union).
- Update `drivers/registry.ts` (`initialize()` registers `new CachedDriverDecorator(MovieContextFactory.driver("pelismart"))`).
- Update `components/ui/ProviderSelector.tsx` (add `buildProviderOption({ id: "pelismart", name: "Pelismart" })` to both fallback arrays).
- Update `utils/navigation.ts` (`inferProviderFromLink`: check `clean.includes("pelismart")` before `megadede` block).
- Update `app/actions/movie.ts` (`getMovieUrl`: read `activeCookieProvider = await getActiveProviderId()` and resolve `stored = providerHint ? get(providerHint, link) : get(activeCookieProvider, link) || getAny(link)`).
- Update `services/v1-catalog.service.ts`:
  - Helper `resolveExplicitEnabledCookie(providers, cookieProvider)`: returns normalized `cookieProvider` ONLY when `cookieProvider` was explicitly supplied and matches an enabled registered provider (returns `undefined` when omitted).
  - In `getDetailPayload`: `explicitProvider ?? explicitCookieProvider ?? (isRegistered(inferred) ? inferred : undefined) ?? (isRegistered(cachedProvider) ? cachedProvider : undefined) ?? resolveActiveProvider(providers, params.cookieProvider)`.
  - In `getStreamPayload`: `const stored = validatedExplicitProvider ? resolved.getStored(validatedExplicitProvider, input.link) : (explicitCookieProvider ? resolved.getStored(explicitCookieProvider, input.link) : undefined) || resolved.getAnyStored(input.link);`.

- [ ] **Step 4: Run targeted tests and full project verification suite**

Run:
1. `node --import ./tests/register.mjs --test tests/drivers/pelismart-registry.test.ts tests/api/v1-routes.test.ts tests/continue-watching-navigation.test.ts`
2. `npm test`
3. `npm run lint`
4. `npx tsc --noEmit`

Expected: ALL tests pass with zero failures, ESLint exits 0, TypeScript strict check exits 0.

- [ ] **Step 5: Commit**

```bash
git add builder/pelismart.build.ts builder/factory.ts drivers/registry.ts components/ui/ProviderSelector.tsx utils/navigation.ts app/actions/movie.ts services/v1-catalog.service.ts tests/drivers/pelismart-registry.test.ts
git commit -m "feat(pelismart): wire provider registration and collision-safe resolution"
```
