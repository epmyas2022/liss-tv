# Remove LaMovie Provider & Fix Shared VOE Extractor Design

**Date:** 2026-12-07  
**Status:** Approved  
**Size:** Small change

---

## 1. Intent & The Why

LaMovie (`lamovie.org`) currently fails to resolve playable streams across 100% of its series/animes and most of its movies because its primary hoster (`vimeos.net`, present on 100% of sampled titles) now gates embeds behind a `pg_challenge` interstitial form, its secondary hoster (`videoapp.zip`, 100%) returns `502 Bad Gateway`, and its remaining movie mirror (`voe.sx`, ~39% of movies, 0% of series) fails because VOE switched to an obfuscated `<script type="application/json">` payload format. Meanwhile, `attempt()` in `utils/utils.ts` discards the underlying provider error and surfaces `"Todas las acciones fallaron después de todos los intentos"`, masking failures across all providers.

Removing the broken `lamovie` provider keeps the provider list reliable, while updating the shared `VoeExtractor` recovers VOE streams for active providers (`megadede`, `pelismart`) and propagating real errors in `attempt()` improves diagnostics platform-wide.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Remove the `lamovie` provider cleanly:**
   - Delete `strategies/lamovie/`, `builder/lamovie.build.ts`, `tests/strategies/lamovie/`, and `tests/drivers/lamovie-registry.test.ts`.
   - Remove `lamovie` wiring from `builder/factory.ts`, `drivers/registry.ts`, `components/ui/ProviderSelector.tsx`, and `utils/navigation.ts`.
   - Ensure `ProviderSelector.tsx` auto-switches to the first available enabled provider when a user's persisted `liss_provider` cookie points to a removed provider ID (such as `"lamovie"`).
2. **Fix shared `VoeExtractor` (`strategies/_shared/extractors/voe.extractor.ts`):**
   - Support VOE's newer `<script type="application/json">["..."]</script>` obfuscated payload (ROT13 → strip separator tokens → Base64 decode → shift `-3` → reverse → Base64 decode → JSON parse `source`/`fallback` HLS URL), while preserving existing legacy extraction paths (`hls`/`mp4` literals, plain base64 tokens, direct `.m3u8`, bounded `window.location.href` redirects).
   - Add unit tests in `tests/strategies/_shared/hoster-extractors.test.ts` (mocked payload, zero live network calls).
3. **Preserve real errors in `attempt()` (`utils/utils.ts`):**
   - When all retry attempts fail and no fallback `attemptAction` is provided, rethrow the last caught `Error` instead of replacing it with the generic `"Todas las acciones fallaron después de todos los intentos"` message (keeping the generic message only when no `Error` instance was captured).

### Non-Goals
- Bypassing or automating `vimeos.net`'s `pg_challenge` gate.
- Adding a replacement provider or an `<iframe>` playback mode.
- Removing `VimeosExtractor` from `strategies/_shared/extractors/` (still referenced by `cinecalidad`).

### Anti-Goals
- Breaking `cinecalidad`, `megadede`, `pelismart`, or existing `MovieDriver` / `HosterExtractor` contracts.
- Leaving dangling `"lamovie"` references in active code or failing tests, or using `any` / live network calls in tests.

---

## 3. Constraints

- Follow `AGENTS.md`: `strict` TypeScript (no `any`, no empty `catch`), clean small functions, Strategy boundaries preserved.
- Keep `DEFAULT_HOSTER_EXTRACTORS` and `VimeosExtractor` intact so `cinecalidad` continues compiling and passing its tests.
- All unit tests (`npm test`), linter (`npm run lint`), and TypeScript check (`npx tsc --noEmit`) must pass with zero live network calls.

---

## 4. Approaches Considered

1. **Full removal of `lamovie` + fix shared `VoeExtractor` + propagate real errors in `attempt()` — Selected**
   - *Trade-offs:* Cleanest codebase with no dead provider sitting in `strategies/`; fixes silent VOE failures in `megadede`/`pelismart` and eliminates masked retry errors. If `vimeos.net` ever drops its challenge gate, `lamovie` can be restored from git history.
2. **Unregister `lamovie` only (keep `strategies/lamovie/` on disk) + fix `VoeExtractor` — Rejected**
   - *Trade-offs:* Keeps unused provider code and test maintenance overhead in the repo for a hoster that may remain gated indefinitely.
3. **Keep `lamovie` with `VoeExtractor` fix + `<iframe>` fallback for Vimeos — Rejected**
   - *Trade-offs:* Loses Vidstack controls, Smart TV navigation, and watch-progress sync on iframe playback, and risks Referer blocking by `vimeos.net`.

---

## 5. Decided Scope & Files

- **Delete:**
  - `strategies/lamovie/` (`client.ts`, `get-all.operation.ts`, `get-detail.operation.ts`, `get-url.operation.ts`, `mappers.ts`, `types.ts`)
  - `builder/lamovie.build.ts`
  - `tests/strategies/lamovie/` (`client.test.ts`, `get-all.test.ts`, `get-detail.test.ts`, `get-url.test.ts`, `mappers.test.ts`)
  - `tests/drivers/lamovie-registry.test.ts`
- **Modify:**
  - `builder/factory.ts`: remove `LaMovieBuilder`, `lamovie` entry, `createLaMovieContext()`, and `"lamovie"` from `driver()` union.
  - `drivers/registry.ts`: remove `lamovie` registration.
  - `components/ui/ProviderSelector.tsx`: remove `lamovie` from fallback lists and auto-fallback when `active` cookie ID is no longer in `mapped`.
  - `utils/navigation.ts`: remove `if (clean.includes("lamovie")) return "lamovie"`.
  - `strategies/_shared/extractors/voe.extractor.ts`: add `<script type="application/json">` decoder ahead of/alongside legacy fallbacks.
  - `utils/utils.ts`: rethrow the last caught `Error` in `attempt()` when retries are exhausted.
  - `tests/strategies/_shared/hoster-extractors.test.ts`: replace `"LaMovie"` label examples in `VimeosExtractor` test with neutral hoster/referer values and add unit tests for the new VOE JSON payload decoder (valid payload + malformed payload graceful fallback).
  - Add a focused unit test for `attempt()` error propagation.

---

## 6. Left to the Builder

- Exact helper naming and decomposition inside `voe.extractor.ts` (e.g., `decodeVoeJsonPayload`).
- Exact file placement of the `attempt()` unit test under `tests/utils/`.
