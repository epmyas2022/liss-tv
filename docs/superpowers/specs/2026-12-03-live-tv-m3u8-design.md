# Live TV ("En Vivo") Module & M3U8 Playlist Cleaner — Design Specification

**Date:** 2026-12-03  
**Workspace:** `C:\Users\Usuario\Desktop\Work\liss-tv`  
**Status:** Approved

---

## 1. Intent & Why

Liss TV currently serves on-demand movies and series across multiple VOD providers (`SoloLatino`, `Gnula`, `SeriesLan`, `Megadede`, `SeriesMetro`, `Cinecalidad`, `Pelismart`, `LaMovie`). The user wants to add a **Live TV ("En Vivo")** module that:

1. Loads **one or more M3U / M3U8 playlists** configured via `.env` behind an abstract, SOLID/OCP architecture so new playlist formats or sources can be added without modifying consumers or UI.
2. Includes a **CLI playlist cleaner script** to run before adding a playlist to `.env`—removing dead, timed-out, or non-playable links and emitting a clean `.m3u` file.
3. Delivers a **bespoke Apple TV (tvOS Live)-inspired UI** with full-bleed cinema playback, translucent frosted-glass overlays, 16:9 focusable channel cards, instant zapping, and Smart TV / Mobile / Desktop support, using `/logo-with-background.png` as the fallback image when a channel has no `tvg-logo`.
4. **Zero regression to existing Movies/Series features:** existing `Navbar` movie `ProviderSelector`, `NetflixSearch`, VOD players, and `/api/video/m3u8` remain untouched.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Abstract multi-playlist architecture (OCP / DIP):** support 1 or N playlists configured in `.env` (remote HTTP/HTTPS URLs and local `.m3u`/`.m3u8` file paths) via a `PlaylistSourceStrategy` interface and registry.
- **Shared M3U core (DRY):** a single M3U parser, normalizer, serializer, and concurrent HLS liveness prober shared by both the Next.js server runtime and the CLI cleaner script.
- **Reliable CLI cleaner (`npm run live:clean`):** accept a remote URL or local `.m3u` file, concurrently verify real browser-playable HLS streams (following master -> variant playlists and checking segment reachability), repair UTF-8 mojibake (e.g., `EspaÃ±a` -> `España`), filter dead/unplayable streams, and write a clean `.m3u` output + structured summary report.
- **Credential & URL protection:** never expose raw `.env` playlist URLs or private upstream IPTV stream URLs/tokens to the browser client; serve channels through a dedicated server-side live proxy (`/api/live/stream`) using stateless encrypted tokens and `Cache-Control: no-store`.
- **Apple TV (tvOS Live) experience at `/en-vivo`:**
  - Full-bleed live video viewport (`100dvh`) with auto-hiding translucent frosted-glass HUD.
  - Own floating header (with links back to `Inicio`, `Películas`, `Series`, `En Vivo`, `Mi Lista` + user avatar) and own instant client-side channel search (by name, number, or category).
  - **Unified channel catalog:** all playlists configured in `.env` are merged seamlessly into one unified guide (with cross-playlist stream URL deduplication) — **no playlist selector UI**; adding more playlists in `.env` simply adds more channels into the guide.
  - Bottom floating 16:9 focusable channel shelf (specular white focus ring, typography cleanly below each card, minimal crimson dot on active channel, category segmented filter).
  - Expandable "Guía completa" drawer/view with category rails & search.
  - Instant zapping (`CH -` / `CH +`, keyboard `ArrowUp`/`ArrowDown` or `/` for search, Smart TV D-Pad via `FocusContextProvider`/`FocusElementProvider`), plus client-side favorite channels persisted in `localStorage`.
  - Fallback logo: `/logo-with-background.png` whenever `tvg-logo` is absent or errors on load.

### Non-Goals
- No UI-based playlist CRUD or database storage of M3U URLs (playlists are configured strictly via `.env`).
- No XMLTV / EPG program schedule grid (only channel metadata from M3U attributes; extensible later).
- No server-side transcoding (FFmpeg) or `mpegts.js` demuxing for raw non-HLS MPEG-TS streams (e.g., extensionless `/play/a0pm` streams). Unplayable non-HLS streams are filtered out by the cleaner by default.
- No runtime background polling/auto-cleaning daemon in SQLite.

### Anti-Goals (Failure Conditions)
- Modifying or breaking existing Movies/Series `ProviderSelector`, `NetflixSearch`, VOD `VideoPlayer`, or `/api/video/m3u8`.
- Exposing raw M3U URLs or IPTV stream credentials in client props, JSON API responses, or rewritten `.m3u8` manifests.
- Caching live HLS media playlists (which freezes live TV streams).
- Generic "AI template" aesthetics (emojis in UI chrome, rainbow category glow blobs, cluttered pill soup).

---

## 3. Constraints

- **Stack:** Next.js 16.3.0 App Router, React 19, TypeScript (`strict: true`, no `any`, no `@ts-ignore`, no empty `catch`), Tailwind CSS 4, `@vidstack/react` (`1.15.6`), `@noriginmedia/norigin-spatial-navigation-react`, `lucide-react`, Node.js built-in test runner (`npm test` -> `node --import ./tests/register.mjs --test tests/**/*.test.ts tests/**/**/*.test.ts`, max 2 directory levels under `tests/`).
- **No new npm dependencies:** use Node built-ins (`fetch`, `node:crypto`, `node:fs/promises`, `node:path`) and existing dependencies (`@vidstack/react`, `lucide-react`, `zustand` if helpful).
- **Explicit ESM imports:** never use directory imports (e.g., use `./index` instead of `.`) so `tests/register.mjs` succeeds.
- **Language contract:** code, identifiers, comments, and technical docs in English; UI strings in neutral/professional Spanish matching Liss TV (`Inicio`, `Películas`, `Series`, `En Vivo`, `Mi Lista`, `Guía completa`, `Favoritos`, `Buscar canal...`).
- **Existing repo conventions (`AGENTS.md`):** `kebab-case` filenames for domain/modules, `PascalCase` React components, `camelCase` functions/vars, `@/` path alias, mocked unit tests (no live HTTP calls in unit tests).

---

## 4. Approaches Considered

### Approach 1 — Dedicated `live-tv` Domain Module (Strategy Pattern) + Shared Core with CLI + Dedicated `/api/live/stream` Proxy *(Selected)*
- **Design:** Create a clean, isolated domain under `lib/live-tv/` implementing `PlaylistSourceStrategy` (`RemoteM3uSource`, `LocalM3uSource`) + `PlaylistRegistry` driven by `.env`, a pure M3U parser/serializer, a concurrent HLS prober, and a `LiveCatalogService`. Reuse the exact same parser, prober, and serializer in `scripts/clean-m3u.ts`. Serve live HLS through a dedicated `/api/live/stream` route with stateless AES-256-GCM opaque tokens and `Cache-Control: no-store`, and render `/en-vivo` with a dedicated `LiveVideoPlayer` (`streamType="live"`).
- **Tradeoffs:** Introduces a new domain module alongside `strategies/` rather than reusing movie contracts, but guarantees 0% risk to VOD providers/player/proxy, hides private IPTV URLs completely, follows ISP/OCP cleanly, and eliminates duplication between the app and the cleaner CLI.

### Approach 2 — Plug Live TV into Existing Movie `strategies/` Registry (`GetAll` / `GetDetail` / `GetUrl`)
- **Design:** Register M3U playlists as another movie provider in `builder/factory.ts` and `drivers/registry.ts`.
- **Tradeoffs:** Violates ISP/LSP because VOD contracts expect `Movie`, `MovieDetail`, seasons/episodes, SQLite `movie.store`, and `ProviderSelector` on `/`. Forces cross-cutting edits into existing Movies/Series code—directly contradicting the constraint not to disturb existing functionality.

### Approach 3 — Dedicated `live-tv` Module + SQLite Runtime Auto-Cleaner
- **Design:** Same as Approach 1 plus a SQLite table and background health-check job automatically removing dead channels at runtime.
- **Tradeoffs:** Adds operational complexity, DB schema maintenance, and continuous outbound probing traffic from the Next.js server when the user already intends to run the CLI cleaner prior to configuring `.env`. Can be layered onto Approach 1 later if ever desired.

**Decision:** **Approach 1** was selected by the user.

---

## 5. Detailed Architecture

### 5.1 Environment Configuration (`.env`)

Support **1 or N playlists** via a single env var `LIVE_PLAYLISTS` (plus optional `LIVE_TOKEN_SECRET` for signing live proxy tokens and optional `LIVE_CACHE_TTL_MS` defaulting to `300_000` ms / 5 minutes):

Supported `LIVE_PLAYLISTS` formats (parsed cleanly in `lib/live-tv/env-config.ts`):
1. **Single bare source:**
   ```env
   LIVE_PLAYLISTS="https://gist.githubusercontent.com/.../canales.m3u"
   ```
   *(auto-named `"Principal"`, id `"principal"`)*
2. **Named or comma/semicolon-separated entries (1 or many):**
   ```env
   LIVE_PLAYLISTS="Canales Latam=https://.../canales.m3u;Deportes=./data/deportes.m3u"
   ```
   *(Note: split on `;` or `,` when followed by `http://`, `https://`, `./`, `/`, or `<name>=` so URLs containing commas in query strings are never broken; `;` is the documented primary separator.)*
3. **JSON array (for full explicit control):**
   ```env
   LIVE_PLAYLISTS='[{"id":"latam","name":"Canales Latam","source":"https://.../canales.m3u"},{"id":"local","name":"Local","source":"./data/local.m3u"}]'
   ```

**Edge cases:**
- Empty or missing `LIVE_PLAYLISTS` -> `/en-vivo` renders a clean Apple TV empty-state screen explaining how to configure `LIVE_PLAYLISTS` (never crashes SSR).
- One playlist failing to load when multiple are configured -> log warning server-side, serve the healthy playlists, and surface a non-blocking partial-error indicator rather than failing the whole page.

### 5.2 Domain Module (`lib/live-tv/`)

```text
lib/live-tv/
├── types.ts                  # Domain contracts, DTOs, LivePlaylistError
├── encoding.ts               # UTF-8 mojibake repair (e.g., EspaÃ±a -> España) & text normalization
├── parser.ts                 # Pure M3U/M3U8 parser (#EXTINF, attributes, #EXTGRP, #EXTVLCOPT)
├── serializer.ts             # Clean M3U serializer preserving metadata & headers
├── env-config.ts             # Parses LIVE_PLAYLISTS (1 or N entries: bare, named, JSON)
├── sources/
│   ├── types.ts              # PlaylistSourceStrategy interface
│   ├── remote-m3u.source.ts  # Fetches http(s):// M3U with timeout & server-side TTL cache
│   ├── local-m3u.source.ts   # Reads local .m3u/.m3u8 files safely from disk
│   └── registry.ts           # Strategy resolver (matches source -> strategy; OCP extension point)
├── prober.ts                 # Concurrent HLS stream liveness & playability verifier
├── token.ts                  # Stateless AES-256-GCM opaque token encrypt/decrypt for /api/live/stream
├── manifest-rewriter.ts      # Rewrites HLS master/media playlists to opaque /api/live/stream?t=<token>
├── catalog.service.ts        # Loads configured playlists, merges & numbers channels, builds PublicLiveChannel DTOs
└── index.ts                  # Barrel exports
```

#### Core Contracts (`lib/live-tv/types.ts`)
- **`LiveStreamHeaders`:** `{ userAgent?: string; referer?: string; origin?: string }` (extracted from `#EXTVLCOPT:http-user-agent=...`, `#EXTVLCOPT:http-referrer=...`, `#EXTVLCOPT:http-origin=...`).
- **`RawM3uEntry`:** `{ name: string; url: string; group: string; logo?: string; tvgId?: string; tvgName?: string; headers: LiveStreamHeaders; rawExtinfAttributes: Record<string, string>; rawVlcOpts: string[] }`.
- **`LiveChannel` (server-only, includes `streamUrl` & `headers`):**
  - `id: string` (deterministic short hash from `playlistId + normalizedName + streamUrl`)
  - `number: number` (1-based sequential channel number across the catalog, e.g., `1`, `2`, ...)
  - `name: string`
  - `group: string` (normalized; empty/`-` mapped to `"General"`)
  - `logo: string | null` (valid `http(s)://` URL or `null`; UI falls back to `/logo-with-background.png`)
  - `playlistId: string`
  - `playlistName: string`
  - `streamUrl: string`
  - `headers: LiveStreamHeaders`
- **`PublicLiveChannel` (client-safe DTO — ZERO upstream URLs or headers):**
  - `id`, `number`, `name`, `group`, `logo`, `playlistId`, `playlistName`, `playbackUrl: "/api/live/stream?channelId=<id>"`.
- **`LivePlaylistDescriptor`:** `{ id: string; name: string; channelCount: number }`.
- **`PlaylistSourceStrategy`:**
  ```ts
  export interface PlaylistSourceStrategy {
    readonly kind: string;
    supports(source: string): boolean;
    load(descriptor: PlaylistConfigEntry): Promise<string>;
  }
  ```
  Adding a future strategy (e.g., Xtream Codes API, MinIO bucket, S3) requires only creating a new file in `lib/live-tv/sources/` and registering it in `registry.ts`.

#### M3U Parser Details (`lib/live-tv/parser.ts`)
- Handles `\r\n` and `\n`, BOM, blank lines, and comment section headers (`# === ... ===`).
- Parses `#EXTINF:<duration> <attrs>,<title>` including quoted attributes (`tvg-logo`, `tvg-id`, `tvg-name`, `group-title`) and channel display name after the last unquoted comma.
- Supports `#EXTGRP:<group>` fallback when `group-title` is missing or empty.
- Supports `#EXTVLCOPT:http-user-agent=...`, `#EXTVLCOPT:http-referrer=...`, `#EXTVLCOPT:http-origin=...` (accumulated for the next stream URL and reset after consuming).
- Repairs common Latin-1-read-as-UTF-8 mojibake (`EspaÃ±a` -> `España`, `PelÃ­culas` -> `Películas`, `MÃºsica` -> `Música`) in both channel names and group titles via `encoding.ts`.
- Normalizes `group-title`: trims whitespace, treats `""` or `"-"` as `"General"`.
- Ignores invalid/non-HTTP(S) stream URLs cleanly.
- Deduplicates identical stream URLs within each playlist and across merged playlists in `LiveCatalogService` (preserving the first occurrence).

### 5.3 Dedicated Live HLS Proxy (`/api/live/stream`)

To ensure **zero regressions** to `/api/video/m3u8` and **zero exposure** of private IPTV stream URLs/credentials:

- **Endpoint:** `app/api/live/stream/route.ts` (`GET`)
- **Authentication & CORS (architectural call):**
  - Because `middleware.ts` protects `/en-vivo` with `pb_auth` while excluding `/api/*`, `/api/live/stream?channelId=<id>` validates the caller's `pb_auth` cookie (or `Authorization: Bearer <token>` header) against PocketBase (`auth-refresh`), returning `401` if unauthenticated.
  - Sub-requests (`?t=<opaqueToken>`) are authorized solely by the short-lived AES-256-GCM signed opaque token issued by the authenticated `?channelId=` entry request—avoiding PocketBase latency on 2–6s live playlist/segment polls while remaining SSRF-safe and unguessable.
  - Responses are same-origin (no wildcard `Access-Control-Allow-Origin: *`).
- **Outbound Transport Policy:**
  - `RemoteM3uSource`, `prober.ts`, and `/api/live/stream` always use **direct native `fetch`** (completely ignoring `USE_PROXY` / `utils/proxy.ts`).
- **Two request modes:**
  1. **Entry manifest (`GET /api/live/stream?channelId=<id>`):**
     - Verifies PocketBase auth (`pb_auth` cookie / `Bearer` token); returns `401` if missing/invalid.
     - Looks up `LiveChannel` via `LiveCatalogService` (server-side). Returns `404` if unknown.
     - Fetches `channel.streamUrl` using `channel.headers` (`User-Agent` defaulting to `BROWSER_UA`, optional `Referer`/`Origin`), following redirects (capturing `res.url` as the effective base URL for relative URI resolution!).
     - Validates HLS manifest (`#EXTM3U` or `#EXT-X-`). Returns `502` if upstream is down or non-HLS.
     - Rewrites every sub-manifest, encryption key (`#EXT-X-KEY` `URI="..."`), audio/subtitle rendition (`#EXT-X-MEDIA` `URI="..."`), map (`#EXT-X-MAP` `URI="..."`), and media segment URL through `manifest-rewriter.ts` into `/api/live/stream?t=<opaqueToken>&kind=<manifest|segment>`.
     - Responds with `Content-Type: application/vnd.apple.mpegurl`, `Cache-Control: no-store, no-cache, must-revalidate`.
  2. **Opaque token proxy (`GET /api/live/stream?t=<opaqueToken>&kind=<manifest|segment>`):**
     - Decrypts and verifies expiry (`exp`, 6h TTL) via `lib/live-tv/token.ts` (AES-256-GCM with secret from `LIVE_TOKEN_SECRET` / `LIVE_PLAYLISTS` fallback). Invalid/expired tokens return `403` -> **SSRF-safe** (cannot proxy arbitrary URLs).
     - If `kind === "manifest"` (or upstream `Content-Type` indicates m3u8 / body starts with `#EXTM3U`): rewrites nested URIs with fresh opaque tokens and returns `Cache-Control: no-store`.
     - If `kind === "segment"`: streams upstream response with `ReadableStream` backpressure (no `Content-Length` on chunked streams to prevent HTTP/2 `PROTOCOL_ERROR`), `Cache-Control: no-store`, fast 1-retry on transient `5xx`/network blip, and `AbortSignal` propagation when the user zaps to another channel.
- **Note on `token.ts` secret:** If `LIVE_TOKEN_SECRET` is unset, derive a 32-byte key via SHA-256 from `LIVE_PLAYLISTS` + a process-level fallback constant so tokens remain valid across Next.js route workers without requiring an extra mandatory env var.

### 5.4 M3U8 Cleaner CLI Script (`scripts/clean-m3u.ts`)

- **Command:** `npm run live:clean -- --input <url-or-file> --output <output-file> [options]`
  - Executed via `node --import ./tests/register.mjs scripts/clean-m3u.ts` (matching the repo's existing TypeScript execution pipeline with zero new dependencies; also buildable if needed).
- **CLI flags:**
  - `--input, -i <url|path>` *(required)*: remote M3U URL (e.g. the Gist URL) or local `.m3u` file path.
  - `--output, -o <path>` *(optional)*: destination `.m3u` file (defaults to `<input-basename>.clean.m3u` in current working directory, or `canales.clean.m3u` for remote URLs).
  - `--concurrency, -c <number>` *(default: `12`)*: max parallel probes (with per-host throttling / connection cap so one slow host does not starve the worker pool).
  - `--timeout, -t <ms>` *(default: `6000`)*: per-request HTTP timeout.
  - `--verify-segment` / `--no-verify-segment` *(default: `true`)*: after verifying `#EXTM3U`, follows a master playlist to its first variant media playlist and performs a lightweight probe (`HEAD` or `Range: bytes=0-1023` / aborted `GET`) on the first media segment to confirm actual video bytes flow (catches "alive manifest, dead CDN segments" channels!).
  - `--expand-nested` *(default: `false`)*: optional flag to recursively expand entries whose URL points to another `.m3u` playlist (like the 5 GitHub raw playlists found in `canales.m3u`); when `false`, nested `.m3u` entries are cleanly reported and dropped as non-streamable direct channels.
  - `--report <path>` *(optional)*: writes a JSON summary report with counts and dead reasons.
- **Probe logic (`lib/live-tv/prober.ts`):**
  - Sends `GET` with channel `#EXTVLCOPT` `User-Agent`/`Referer` (defaulting to `BROWSER_UA`) and `AbortSignal.timeout(timeoutMs)`.
  - Rejects non-2xx HTTP status (`403`, `404`, `444`, `5xx`), timeouts, DNS/TCP errors, HTML error pages, and raw non-HLS streams (when response does not contain `#EXTM3U` / `#EXT-X-`).
  - If the manifest is a **Master Playlist** (`#EXT-X-STREAM-INF`), resolves the first variant URL relative to the final redirected URL and verifies that variant returns a valid Media Playlist (`#EXTINF` or `#EXT-X-TARGETDURATION`).
  - If `--verify-segment` is enabled, resolves the first media segment URL from the Media Playlist and verifies HTTP 2xx/206 response (reading at most initial bytes and cancelling the stream body immediately so bandwidth usage stays minimal).
  - Classifies every entry into `alive` or a typed failure reason: `timeout`, `network_error`, `http_error`, `not_hls`, `empty_playlist`, `dead_variant`, `dead_segment`.
- **Output:**
  - Live terminal progress indicator (`[124/584] alive=41 dead=83 ...`) and final summary table grouped by failure reason.
  - Clean `#EXTM3U` file written atomically (temp file -> rename), preserving cleaned UTF-8 names/groups, `tvg-logo`, `tvg-id`, and `#EXTVLCOPT` headers, sorted neatly by category + name (or preserving original order via `--preserve-order`).

### 5.5 Apple TV ("tvOS Live") UI Architecture (`app/en-vivo/` & `components/live-tv/`)

#### Routing & Isolation
- **Existing files touched:**
  - `components/layout/Navbar.tsx`: add `{ label: "En Vivo", href: "/en-vivo", icon: Radio }` to `NAV_ITEMS` (appears in desktop nav and mobile bottom dock) and highlight when `pathname.startsWith("/en-vivo")`. Do **not** alter `ProviderSelector` or `NetflixSearch`.
- **New route:**
  - `app/en-vivo/page.tsx` (Server Component, `export const dynamic = "force-dynamic"`): loads unified `PublicLiveChannel[]` via `LiveCatalogService`, renders `<LiveTvWorkspace initialChannels={...} partialErrors={...} />`.
  - `app/en-vivo/loading.tsx`: dark obsidian Apple TV skeleton matching `/en-vivo`.

#### Visual & Interaction Design (`components/live-tv/`)
```text
components/live-tv/
├── LiveTvWorkspace.tsx       # Client orchestrator: active channel, HUD auto-hide, keyboard/D-Pad zapping, filters, favorites
├── LiveVideoPlayer.tsx       # Dedicated Vidstack player (streamType="live", live HLS config, auto-retry, error/offline overlay)
├── LiveTopBar.tsx            # Apple TV frosted-glass top bar (brand, segmented nav pill, search trigger, user avatar)
├── LiveChannelShelf.tsx      # Floating bottom tvOS 16:9 channel shelf + category segmented bar + channel info HUD
├── LiveChannelCard.tsx       # Reusable 16:9 Apple TV focusable card (specular focus ring, fallback /logo-with-background.png, text below)
├── LiveGuideDrawer.tsx       # Fullscreen frosted "Guía completa" overlay with category horizontal rails + instant search
└── useLiveFavorites.ts       # Client-side localStorage hook for favorite channel IDs (SSR-safe via useSyncExternalStore)
```

Key Apple TV craft details:
- **Full-bleed canvas:** `LiveVideoPlayer` fills `100vw × 100dvh` (`fixed inset-0 bg-black`).
- **Auto-hiding HUD:** Moving mouse, tapping screen, or pressing any D-Pad / arrow key reveals `LiveTopBar` and `LiveChannelShelf` smoothly (`opacity` + `translate-y` transition) and auto-hides after 4.5 seconds while playing (stays visible when guide/search is open or player has an error/paused state).
- **Material language:** Authentic frosted glass (`bg-[#1c1c20]/55 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22)]`), pure monochrome neutrals, zero emojis, zero rainbow glows, crimson `#e50914` / `#ff2d38` reserved strictly for the live signal indicator and brand accent.
- **Channel Card (`LiveChannelCard.tsx`):**
  - 16:9 rounded superellipse (`rounded-[14px]`) subtle brushed-slate surface (`from-[#282a34]/90 to-[#14151a]/95`).
  - Channel number pill top-left (`04`), pulsing crimson dot top-right only when active.
  - Centered logo plate displaying `channel.logo` with `onError` automatic fallback to `/logo-with-background.png` (and directly `/logo-with-background.png` when `channel.logo` is `null`). Note: use standard `<img>` with `loading="lazy"` and `referrerPolicy="no-referrer"` inside the logo plate because third-party `tvg-logo` URLs frequently include SVGs (e.g., Wikimedia `.svg` in `canales.m3u`) or hotlink-protected PNGs that fail `next/image` optimization; `/logo-with-background.png` works seamlessly as the local fallback.
  - Clean typography **below** the card: channel name (`text-[13px] font-semibold`) + subtle category/status subtitle (`Viendo ahora · Deportes`).
  - Focus state (both CSS hover/focus and `FocusElementProvider` for Smart TV): `scale-[1.06] -translate-y-0.5 ring-2 ring-white/90 shadow-2xl`.
- **Zapping & Shortcuts (architectural call for Smart TV D-Pad coexistence):**
  - `CH Anterior` / `CH Siguiente` buttons wrap around within the currently filtered channel list.
  - `PageUp` / `PageDown` (and TV remote `ChannelUp` / `ChannelDown`) **always** zap channels regardless of HUD state.
  - **HUD-aware `ArrowUp` / `ArrowDown`:** when the HUD is **hidden** (fullscreen cinema watching) and guide/search is closed, `ArrowUp` / `ArrowDown` zaps channels directly and flashes a brief channel toast; `Enter` / `ArrowLeft` / `ArrowRight` or mouse/touch reveals the HUD. When the **HUD or Guide/Search is visible**, `ArrowUp` / `ArrowDown` is yielded completely to `@noriginmedia/norigin-spatial-navigation-core` so Smart TV D-Pad users move focus cleanly between `LiveTopBar`, the category segmented bar, `LiveChannelShelf`, and `LiveGuideDrawer` without conflict.
  - Additional shortcuts: `/` opens instant search; `G` toggles `Guía completa`; `F` toggles fullscreen; `M` toggles mute; `Escape` closes search/guide or hides HUD.
  - Smart TV: wrapped in `FocusContextProvider` + `FocusElementProvider` so D-Pad navigation flows smoothly across all interactive controls.
- **Player resilience (`LiveVideoPlayer.tsx`):**
  - Uses `@vidstack/react` `MediaPlayer` with `streamType="live"`, `playsInline`, `autoPlay`, and live-oriented `hls.js` config (`enableWorker: true`, `lowLatencyMode: false`, `liveSyncDurationCount: 3`, `liveMaxLatencyDurationCount: 8`, `maxBufferLength: 20`, `backBufferLength: 10`, `manifestLoadingMaxRetry: 3`, `fragLoadingMaxRetry: 3`). Does **not** attach the VOD `hls-concurrent-loader.ts`.
  - If autoplay with audio is blocked by browser policy, retries muted and shows a clean frosted-glass **"Activar sonido"** pill button.
  - If a channel stream drops or returns 502/timeout at playback time, shows a sleek frosted-glass offline state ("Señal temporalmente no disponible") with one-click **"Reintentar"** and **"Siguiente canal"** buttons (never a broken black screen!).
- **Mobile responsiveness:**
  - On small viewports (`< md`), the live video sits cleanly at top (or landscape fullscreen), the floating top bar compacts to Brand + Back/Menu + Search, and the channel shelf scrolls horizontally with touch swipe + full-screen `Guía completa` sheet.

---

## 6. Testing & Verification Strategy

All unit tests live within 2 directory levels under `tests/` (`tests/live-tv/*.test.ts`) to match `npm test`'s glob (`tests/**/*.test.ts tests/**/**/*.test.ts`), using mocked `fetch` / `fs` (zero live HTTP calls):

1. `tests/live-tv/parser.test.ts`: `#EXTINF` attributes, `#EXTGRP`, `#EXTVLCOPT` headers, mojibake repair (`EspaÃ±a` -> `España`), deduplication, malformed lines, fallback group `"General"`.
2. `tests/live-tv/serializer.test.ts`: round-trip serialization preserving `#EXTINF`, `tvg-logo`, `group-title`, `#EXTVLCOPT`, and clean UTF-8.
3. `tests/live-tv/env-config.test.ts`: single bare URL, single local path, multi-entry `Name=source;Name2=source2`, JSON array, empty/invalid input handling.
4. `tests/live-tv/sources-registry.test.ts`: `RemoteM3uSource` (mocked fetch + TTL cache), `LocalM3uSource` (temp file), OCP custom strategy registration, error handling.
5. `tests/live-tv/prober.test.ts`: alive direct media playlist, alive master -> variant -> segment, dead HTTP 444/404, timeout, non-HLS HTML/raw-TS rejection, dead segment rejection, concurrency limiting.
6. `tests/live-tv/token-and-rewriter.test.ts`: AES-256-GCM encrypt/decrypt round-trip, tamper rejection, expiry rejection, manifest URI rewriting (relative paths, `#EXT-X-KEY`, `#EXT-X-MEDIA`, sub-manifests vs segments) ensuring zero upstream URLs leak.
7. `tests/live-tv/catalog.service.test.ts`: multi-playlist merging, deterministic IDs & channel numbering, partial playlist failure resilience, `PublicLiveChannel` stripping private URLs/headers.
8. Verification commands before completion: `npm test`, `npx tsc --noEmit`, targeted `npx eslint` on all created/modified files, a deterministic local mock-HTTP CLI end-to-end test, and a live smoke-test of `npm run live:clean -- --input https://gist.githubusercontent.com/Eghost1/cdae6249795e033e7d14c49d41590b26/raw/4cfb8d1d3ce513a23eb1d43921c687a5f1955ab6/canales.m3u --output <temp-clean.m3u>` to verify real-world cleaning end-to-end.

---

## 7. Decisions Left to the Builder

- Exact Tailwind utility classes, responsive breakpoints, and animation timings within the Apple TV frosted-glass visual grammar.
- Internal helper decomposition inside `LiveTvWorkspace` and `scripts/clean-m3u.ts` (e.g., CLI argument parsing helper and progress bar formatting).
- Exact local cache eviction policy for `RemoteM3uSource` (simple TTL `Map` keyed by URL is sufficient).
- Adding `.superpowers/` to `.gitignore` during implementation so brainstorm mockups are never committed.
