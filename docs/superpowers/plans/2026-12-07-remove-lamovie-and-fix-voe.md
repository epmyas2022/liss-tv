# Remove LaMovie Provider & Fix Shared VOE Extractor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the non-functional `lamovie` provider cleanly (with stale-cookie fallback), update the shared `VoeExtractor` to decode VOE's newer `<script type="application/json">` payload, and stop `attempt()` from masking the underlying error message.

**Architecture:** Three independent, small units aligned with `AGENTS.md`: (1) add a pure JSON-payload decoder inside `strategies/_shared/extractors/voe.extractor.ts`, (2) preserve the last thrown `Error` inside `utils/utils.ts` `attempt()`, and (3) delete `strategies/lamovie/` + `builder/lamovie.build.ts` + LaMovie tests and strip `lamovie` wiring from `factory.ts`, `registry.ts`, `navigation.ts`, and `ProviderSelector.tsx` while keeping shared `VimeosExtractor` intact for `cinecalidad`.

**Tech Stack:** Next.js 16 (App Router), TypeScript (`strict`), Node native test runner (`node --import ./tests/register.mjs --test`), ESLint.

**Spec:** `docs/superpowers/specs/2026-12-07-remove-lamovie-and-fix-voe-design.md`

## Global Constraints

- `strict` TypeScript: zero `any`, zero `@ts-ignore`, zero empty `catch` blocks.
- Keep `VimeosExtractor` and `DEFAULT_HOSTER_EXTRACTORS` intact so `cinecalidad`, `megadede`, and `pelismart` continue working.
- Unit tests must use mocked responses with zero live network calls.
- All verification gates (`npm test`, `npx tsc --noEmit`, `npm run lint`) must pass before commit/push.
- Conventional Commits only; never add `Co-Authored-By` or AI attribution.

## Review Focus

- Malformed or non-array `<script type="application/json">` blocks in VOE HTML must fail gracefully and fall through to legacy extractors instead of throwing.
- VOE decoded JSON with missing `source` but valid `fallback` (or non-HTTP value) must pick the valid HTTP(S) HLS/MP4 URL cleanly.
- `attempt()` must still invoke `attemptAction` fallback when present, and must fall back to the default message if a non-`Error` value is thrown.
- A user whose `liss_provider` cookie still holds `"lamovie"` must automatically switch in `ProviderSelector` to the first enabled provider rather than leaving a stale value selected.
- Removing `lamovie` must leave zero dangling imports, union members, or failing tests in `tests/` (including `hoster-extractors.test.ts` and `cinecalidad`).

---

### Task 1: Fix Shared `VoeExtractor` for VOE JSON Obfuscated Payloads

**Files:**
- Modify: `strategies/_shared/extractors/voe.extractor.ts`
- Test: `tests/strategies/_shared/hoster-extractors.test.ts`

**Interfaces:**
- Consumes: `HosterExtractor`, `HosterExtractOptions` from `strategies/_shared/extractors/types.ts`
- Produces: `decodeVoeJsonPayload(html: string): string | null` and updated `extractVoeM3u8(embedUrl: string, options?: HosterExtractOptions, depth?: number): Promise<string | null>`

- [ ] **Step 1: Write failing unit tests for VOE JSON payload decoding (valid `source`, fallback URL, malformed payload fallthrough)**

Add tests in `tests/strategies/_shared/hoster-extractors.test.ts` that construct an encoded VOE `<script type="application/json">["<encoded>"]</script>` payload (encoding helper in the test: JSON → base64 → reverse → shift `+3` → base64 → insert separator tokens → ROT13) and verify:
1. `VoeExtractor.extract` returns `parsed.source` (`https://cdn.example.com/hls/master.m3u8`).
2. When `source` is absent, it returns `parsed.fallback`.
3. When `<script type="application/json">` contains invalid JSON/corrupt token, it does not throw and falls back to legacy `'hls': '...'` extraction.
Also update the `"LaMovie"` label/referer in the existing `VimeosExtractor` test to neutral `"vimeos"` / `"https://example.org/"`.

- [ ] **Step 2: Run targeted test to verify RED**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/hoster-extractors.test.ts`
Expected: FAIL on the new VOE JSON payload tests (`null !== "https://cdn.example.com/..."`).

- [ ] **Step 3: Implement `decodeVoeJsonPayload(html: string): string | null` in `strategies/_shared/extractors/voe.extractor.ts`**

Algorithm:
1. Match all `<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi`.
2. Parse JSON; accept string or first string element of array (`Array.isArray(raw) ? raw[0] : raw`).
3. Apply ROT13 on `[a-zA-Z]`, strip tokens `["@$", "^^", "~@", "%?", "*~", "!!", "#&"]`, Base64-decode to UTF-8, shift each code unit by `-3`, reverse string, Base64-decode to UTF-8, `JSON.parse`.
4. Read `source`, `hls`, or `fallback` (first `http://` or `https://` string) and return it.
5. Call `decodeVoeJsonPayload(html)` in `extractVoeM3u8` right after redirect handling (before legacy regex fallbacks).

- [ ] **Step 4: Run targeted test to verify GREEN**

Run: `node --import ./tests/register.mjs --test tests/strategies/_shared/hoster-extractors.test.ts`
Expected: PASS (0 failures).

---

### Task 2: Preserve Real Errors in `attempt()`

**Files:**
- Modify: `utils/utils.ts:39-66`
- Create: `tests/utils/attempt.test.ts`

**Interfaces:**
- Consumes: `Action<T>` from `types/action.ts`
- Produces: `attempt<T>(action: Action<T>): Promise<T>` rethrowing the last `Error` when retries are exhausted and no `attemptAction` is configured.

- [ ] **Step 1: Write failing unit tests in `tests/utils/attempt.test.ts`**

Tests:
1. Rethrows the last `Error` thrown by `execute` after all attempts fail (preserving its exact message and error instance).
2. Still delegates to `attemptAction` when primary action exhausts retries.
3. Falls back to `"Todas las acciones fallaron después de todos los intentos"` when `execute` throws a non-`Error` value or `attempts === 0`.

- [ ] **Step 2: Run targeted test to verify RED**

Run: `node --import ./tests/register.mjs --test tests/utils/attempt.test.ts`
Expected: FAIL on test 1 (receives generic message instead of the original `Error`).

- [ ] **Step 3: Update `attempt()` in `utils/utils.ts`**

Track `let lastError: unknown;` inside `attempt()`. After the retry loop and `if (attemptAction)` fallback, if `lastError instanceof Error`, `throw lastError;`; otherwise throw the existing generic `Error`.

- [ ] **Step 4: Run targeted test to verify GREEN**

Run: `node --import ./tests/register.mjs --test tests/utils/attempt.test.ts`
Expected: PASS (0 failures).

---

### Task 3: Remove LaMovie Provider & Handle Stale Cookies in `ProviderSelector`

**Files:**
- Delete: `strategies/lamovie/` (all 6 files), `builder/lamovie.build.ts`, `tests/strategies/lamovie/` (all 5 files), `tests/drivers/lamovie-registry.test.ts`
- Modify: `builder/factory.ts`
- Modify: `drivers/registry.ts`
- Modify: `components/ui/ProviderSelector.tsx`
- Modify: `utils/navigation.ts`

**Interfaces:**
- Produces: `MovieContextFactory.driver(...)` without `"lamovie"`, `DriverRegistry.getAvailableProviders()` without `"lamovie"`, `ProviderSelector` auto-switching when active cookie ID is missing from available providers.

- [ ] **Step 1: Delete LaMovie strategy, builder, and test files**

Delete `strategies/lamovie/`, `builder/lamovie.build.ts`, `tests/strategies/lamovie/`, and `tests/drivers/lamovie-registry.test.ts`.

- [ ] **Step 2: Remove `lamovie` wiring from `builder/factory.ts`, `drivers/registry.ts`, `utils/navigation.ts`, and `components/ui/ProviderSelector.tsx`**

In `components/ui/ProviderSelector.tsx`, remove the `lamovie` entries from both fallback lists and update the active-provider check so that if `active` is disabled **or** not present in `mapped`, it falls back to the first enabled provider in `mapped` (default `"megadede"`), calls `setActiveProvider(fallback)`, and refreshes.

- [ ] **Step 3: Verify zero dangling active references and run full suite, typecheck, and lint**

Run:
- `git grep -in "lamovie" -- ":!docs/*"` (Expected: no matches)
- `npm test` (Expected: 0 failures)
- `npx tsc --noEmit` (Expected: exit 0)
- `npm run lint` (Expected: 0 errors)

- [ ] **Step 4: Fresh whole-diff code review, commit, and push**

Dispatch a fresh read-only review subagent against the full `git diff` and spec, address any Critical/Important findings with TDD, commit using Conventional Commits (without `Co-Authored-By`), and push to `origin/main`.
