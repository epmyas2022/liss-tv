# Diseño: Pool unificado de extractores y consumidor nativo de addons HTTP estilo Stremio (`stremio-addon-sdk`)

**Fecha:** 2026-12-29
**Alcance:** Backend / Web (`liss-tv` — las mejoras de resolución y extractores benefician automáticamente también a `/api/v1/*` en `lisstv_smarttv`).
**Tamaño:** Proyecto mediano (2 bloques independientes pero complementarios: unificación de extractores propios + cliente/gestor de addons HTTP estilo Stremio).
**Estado:** Pendiente de aprobación del usuario.

---

## 1. Intención y por qué

Aunque el catálogo TMDB muestra miles de películas y series, varios títulos populares fallan al intentar reproducirse (por ejemplo **`Dexter 8x08 — "¿Ya llegamos?"`, `serie/tmdb--1405`**) y el usuario queda sin alternativas reproducibles.

El diagnóstico en vivo sobre `Dexter 8x08` reveló dos problemas estructurales:
1. **Extractores propios subutilizados:** `gnula` sí tenía un stream Latino 100% sano en `vidara.to` (`RGV4dGVyLjIwMDY=.8x08.LAT`), y `VidaraExtractor` ya existe en `strategies/_shared/extractors/vidara.extractor.ts`, pero `gnula` solo probaba su resolver propio (`vdResolve`) y nunca recurría al pool compartido. Además, `VidaraExtractor`, `FastreamExtractor`, `DroploadExtractor` y `SupervideoExtractor` no estaban registrados en `DEFAULT_HOSTER_EXTRACTORS`, y `peliplayhd` ignoraba cualquier hoster distinto de `fastream`.
2. **Dependencia exclusiva de scrapers artesanales:** mantener sitios uno a uno por búsqueda de texto es frágil. El protocolo abierto de **`stremio-addon-sdk`** resuelve streams directamente por **`imdbId` + `S:E`** mediante una llamada HTTP JSON estándar (`GET <addon>/stream/{type}/{imdbId}[:S:E].json`), permitiendo enchufar cualquier addon HTTP gratuito (comunitario o self-hosted) sin modificar código.

---

## 2. Objetivos, no-objetivos y anti-objetivos

### Objetivos
- **Rescate inmediato de proveedores existentes:** unificar `DEFAULT_HOSTER_EXTRACTORS` y conectarlo como fallback en `gnula` y `peliplayhd` (rescatando `Dexter 8x08` y cientos de títulos con `vidara`/`fastream`/`dropload`/`supervideo` sin requerir addons externos).
- **Consumidor estándar de addons HTTP estilo Stremio:** soportar el protocolo `manifest.json` + `/stream/{type}/{imdbId}[:S:E].json` para fuentes HTTP/HLS/MP4 directas, 100% gratis y sin cuentas de pago.
- **Cero fricción para descubrir y configurar addons:** permitir configurar addons tanto por variable de entorno (`STREMIO_ADDON_URLS`) como desde una tarjeta en `/profile` con validación real del `manifest.json` y una guía breve integrada de cómo funcionan y dónde encontrarlos.
- **Integración transparente en auto-play y *"Otras fuentes"*:** priorizar Español/Latino y mayor calidad, respetar `behaviorHints.proxyHeaders` a través del proxy existente y verificar salud HLS/MP4 antes de reproducir.

### No-objetivos
- **Prohibido usar FlareSolverr ni bypasses anti-bot:** no se implementan automatizaciones para saltarse CAPTCHAs, Cloudflare Turnstile, retos de Cloudflare ni proof-of-work (Altcha).
- No descargar ni hacer streaming P2P/BitTorrent (`infoHash`) en el VPS.
- No integrar servicios pagos de Debrid (Real-Debrid / TorBox / AllDebrid).
- No agregar dependencias npm nuevas (el protocolo Stremio es HTTP JSON estándar sobre `fetch`).
- No modificar la interfaz de `strategies/types.ts` ni rediseñar la UI principal.

### Anti-objetivos
- Dejar que un addon lento o caído bloquee la reproducción (timeout estricto por addon y aislamiento con `Promise.allSettled`).
- Permitir SSRF desde la UI hacia direcciones internas del servidor (`127.0.0.1`, `169.254.169.254`, redes privadas RFC1918) al pegar URLs en `/profile`.
- Mostrar avisos de deprecación o enlaces `externalUrl` / `infoHash` como si fueran videos reproducibles.

---

## 3. Restricciones

- **`AGENTS.md`:** TypeScript `strict` (sin `any`, sin `@ts-ignore`), patrón Strategy intacto, errores tipados, pruebas unitarias con `fetch` mockeado (cero red real en `npm test`).
- **Seguridad:**
  - URLs agregadas desde `/profile` deben ser `https://`, sin credenciales embebidas y con validación de host público (bloqueando `localhost`, IPs loopback/privadas/link-local).
  - URLs de red local/Docker (p. ej. un `NuvioStreamsAddon` self-hosted en `http://nuvio:7000/manifest.json`) solo se admiten vía variable de entorno de servidor `STREMIO_ADDON_URLS`.
- **Rendimiento:** si no hay addons Stremio configurados, el overhead en resolución de streams es `0 ms`.

---

## 4. Enfoques considerados

| Enfoque | Descripción | Trade-offs | Decisión |
| --- | --- | --- | --- |
| **A. Solo cliente de addons HTTP Stremio** | Consumir URLs `manifest.json` por `imdbId` vía protocolo Stremio. | Extensible sin tocar código, pero no rescata fallos en tus 8 proveedores actuales si el usuario aún no configura addons. | Descartado |
| **B. Híbrido: pool de extractores unificado + cliente/gestor de addons HTTP Stremio** | Registrar todos los extractores limpios en `DEFAULT_HOSTER_EXTRACTORS`, conectarlos a `gnula`/`peliplayhd`, y agregar soporte plug-and-play para addons HTTP compatibles con `stremio-addon-sdk` + gestor en `/profile`. | Algo más de código inicial que A, pero rescata de inmediato títulos como `Dexter 8x08` hoy mismo **y** deja lista la plataforma para enchufar cualquier addon HTTP gratuito (público o self-hosted). | **Elegido** |
| **C. Microservicio separado con `stremio-addon-sdk` + puente P2P/Torrent en VPS** | Resolver torrents (tipo Torrentio) y convertirlos a HTTP en el servidor. | Cobertura muy alta, pero consume mucho disco/ancho de banda y expone la IP del VPS a redes P2P (riesgo DMCA sin VPN/Debrid). | Descartado |

---

## 5. Diseño técnico

### 5.1 Parte 1 — Unificación del pool de extractores compartidos
1. **`strategies/_shared/extractors/index.ts`:**
   - Registrar en `DEFAULT_HOSTER_EXTRACTORS` los 4 extractores ya existentes que estaban fuera del pool por defecto, ordenados por prioridad:
     - `VidaraExtractor` (prioridad `-1`, MPEG-TS limpio)
     - `FastreamExtractor`
     - `StreamwishExtractor`
     - `DoodstreamExtractor`
     - `VoeExtractor`
     - `VidhideExtractor`
     - `DroploadExtractor`
     - `SupervideoExtractor`
     - `VimeosExtractor`
2. **`strategies/gnula/get-url.operation.ts`:**
   - Mantener intactos los resolvers propios (`vdResolve`, `sfResolve`, `ttResolve`).
   - Cuando para un `server.src` el resolver propio no exista o no devuelva un stream válido, intentar fallback con `findHosterExtractor("", server.src, DEFAULT_HOSTER_EXTRACTORS)` → `extractHosterCandidateUrls(...)` → health-check (`checkHlsManifestHealth` o `checkDirectVideoHealth` según `extractor.mediaType`), envolviendo el resultado con el proxy adecuado (`formatM3u8ProxyUrl` / `formatDirectVideoProxyUrl`) y su `embedOrigin` real como `referer`.
   - Esto rescata automáticamente `Dexter 8x08` (`https://vidara.to/e/tkQiYbs6NNstL`) y cualquier otro título de `gnula` con `vidara.to` u otros hosters soportados.
3. **`strategies/peliplayhd/get-url.operation.ts`:**
   - En lugar de limitar cada `trembed` únicamente a `FastreamExtractor`, buscar el extractor compatible en `DEFAULT_HOSTER_EXTRACTORS` (permitiendo pasar `extractors` por DI en pruebas), verificar salud según `mediaType` (`hls` vs `mp4`) y devolver proxy HLS o directo.

### 5.2 Parte 2 — Almacenamiento y seguridad de addons Stremio (`services/stremio-addon.store.ts`)
- Tabla SQLite `stremio_addons` en `data/movies.db`:
  - `id TEXT PRIMARY KEY` (ID del manifest o hash estable de `base_url`)
  - `name TEXT NOT NULL`
  - `description TEXT NOT NULL DEFAULT ''`
  - `manifest_url TEXT NOT NULL UNIQUE`
  - `base_url TEXT NOT NULL`
  - `types_json TEXT NOT NULL` (JSON de `string[]`, ej. `["movie","series"]`)
  - `enabled INTEGER NOT NULL DEFAULT 1`
  - `created_at INTEGER NOT NULL`
- Funciones:
  - `listStoredStremioAddons(options?)`
  - `upsertStremioAddon(record, options?)`
  - `setStremioAddonEnabled(id, enabled, options?)`
  - `deleteStremioAddon(id, options?)`
  - `getEffectiveStremioAddons(options?)`: combina los addons habilitados en SQLite con los declarados en `process.env.STREMIO_ADDON_URLS` (deduplicando por `baseUrl`), marcando `source: "env" | "db"`.
- Validación SSRF (`validatePublicAddonUrl`):
  - Para URLs introducidas desde la UI: exige `https:`, rechaza `username`/`password` en la URL, y rechaza `localhost`, `.local`, `.internal` e IPs privadas/loopback/link-local (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`, `fe80::/10`).
  - Las URLs de `STREMIO_ADDON_URLS` (controladas solo por el administrador del servidor) pueden usar `http://` o hosts internos de Docker.

### 5.3 Parte 3 — Cliente protocolo Stremio (`services/stremio-addon.service.ts`)
- `fetchAndValidateAddonManifest(rawUrl, deps?)`:
  - Normaliza la URL (acepta tanto `https://host/foo/manifest.json` como `https://host/foo`, asegurando `/manifest.json` para consulta y guardando `baseUrl` sin `/manifest.json`).
  - `GET <manifestUrl>` con timeout `6_000 ms`.
  - Valida que el JSON tenga `id`, `name` y soporte el recurso `"stream"` (ya sea `"stream"` en `resources` o objeto `{ name: "stream", ... }`).
  - Retorna metadata tipada (`StremioAddonManifestSummary`) o lanza `StremioAddonError`.
- `queryStremioAddonStreams(target, deps?)`:
  - Recibe `{ type: MediaType; imdbId: string; season?: number; episode?: number }`.
  - Convierte `type`: `"movie"` → `"movie"`, `"serie"` → `"series"`.
  - Path estándar:
    - Película: `${baseUrl}/stream/movie/${encodeURIComponent(imdbId)}.json`
    - Serie: `${baseUrl}/stream/series/${encodeURIComponent(`${imdbId}:${season}:${episode}`)}.json`
  - Consulta todos los addons habilitados compatibles con `type` en paralelo (`timeout 5_000 ms` por addon, `Promise.allSettled`).
  - Filtra streams reproducibles por HTTP:
    - Requiere `typeof stream.url === "string" && /^https?:\/\//i.test(stream.url)`.
    - Descarta `infoHash` sin `url`, `externalUrl` sin `url` y URLs conocidas de aviso/deprecación.
  - Clasificación y ordenamiento por relevancia:
    - **Idioma:** Latino (`+40`) > Español/Castellano (`+30`) > Subtitulado (`+15`) > Inglés/Otro (`0`), detectado en `name`, `title`, `description`.
    - **Calidad:** `2160p/4K` (`+12`) > `1080p` (`+10`) > `720p` (`+6`) > SD (`+2`).
  - Extrae `headers` de `stream.behaviorHints?.proxyHeaders?.request` (si existen) y `referer` (`Referer` / `referer`), detecta si es HLS (`.m3u8` o `manifest`) o directo (`.mp4`/`.mkv`/`.webm`), y expone `toProxiedStremioUrl(stream)` usando `formatM3u8ProxyUrl` / `formatDirectVideoProxyUrl`.
- `resolvePlayableStremioStream(target, deps?)`:
  - Recorre los streams priorizados, ejecuta health-check (`checkHlsManifestHealth` o `checkDirectVideoHealth`), y devuelve el primer stream sano (`primary` + opcional `fallbackUrl`) como objeto `Url` estándar del dominio.

### 5.4 Parte 4 — Integración en resolución TMDB (`services/tmdb-source-resolver.service.ts`)
- **En `resolveTmdbStream`:**
  - Si `preferredProvider` empieza por `"stremio:"` y `preferredLink` trae la URL/payload del stream seleccionado manualmente, lo resuelve directo (con proxy + headers).
  - En flujo automático: primero intenta las fuentes `high` de los proveedores locales (rápido y ya cacheado); si no hay ninguna o todas fallan **y** existe `imdbId` **y** hay addons Stremio habilitados, intenta automáticamente `resolvePlayableStremioStream({ type, imdbId, season, episode })`.
- **En *"Otras fuentes"* (`resolveTmdbSources` / `findAlternateProvidersAction`):**
  - Cuando hay `imdbId` y addons Stremio habilitados (y para series cuando hay `season` y `episode`), agrega los mejores streams HTTP de los addons (hasta 3 por addon) como `AlternateProviderMatch` con:
    - `provider`: `stremio:${addon.id}`
    - `providerName`: `${addon.name}` (ej. `"Nuvio Streams"`)
    - `title`: etiqueta limpia con idioma/calidad (ej. `"1080p · Latino"`)
    - `confidence`: `"high"`, `matchReason`: `"imdb_id"`, `score`: `1`
    - `context`: `{ provider: "stremio:...", stremioUrl, stremioHeaders, mediaType }`
  - En `resolveAlternateStream`: si `input.provider.startsWith("stremio:")`, delega al resolver Stremio usando `detailContext.stremioUrl` + `stremioHeaders` sin pasar por `DriverRegistry`.

### 5.5 Parte 5 — Gestión de Addons y guía integrada en `/profile`
- **Server Actions (`app/actions/stremio-addons.ts`):**
  - `listStremioAddonsAction()`
  - `addStremioAddonAction(manifestUrl)` (valida URL pública + descarga y valida `manifest.json` + guarda en SQLite)
  - `toggleStremioAddonAction(id, enabled)`
  - `removeStremioAddonAction(id)`
  - Todas verifican sesión de usuario autenticado antes de mutar.
- **Componente UI (`components/ui/StremioAddonsCard.tsx`), integrado en `ProfileView.tsx`:**
  - Diseño consistente con el estilo oscuro/glass de `/profile`.
  - Input para pegar una URL `.../manifest.json` + botón **"Validar y agregar"** con feedback claro de error/éxito.
  - Lista de addons configurados (distinguiendo los de `.env` como solo lectura vs los guardados en BD con switch activar/desactivar y botón eliminar).
  - Bloque desplegable **"¿Cómo funcionan los addons Stremio y dónde conseguirlos?"** explicando en lenguaje simple:
    1. Qué es un addon HTTP de `stremio-addon-sdk` (solo necesita su enlace `manifest.json`, sin cuentas ni descargas).
    2. Dónde buscar addons gratuitos HTTP/Español (`stremio-addons.net`, buscando etiquetas HTTP/Direct/Spanish/Latino).
    3. Cómo conectar uno self-hosted (ej. `NuvioStreamsAddon` o `MediaFusion` en Docker usando `STREMIO_ADDON_URLS`).

---

## 6. Decisiones propuestas (marcadas para tu revisión)
- **Orden de prioridad en auto-play:** probar primero tus proveedores locales `high` (ya rescatados con `VidaraExtractor` y pool compartido) y usar los addons Stremio como respaldo automático inmediato (y disponibles en todo momento en *"Otras fuentes"*).
- **Seguridad SSRF:** desde `/profile` solo se permiten URLs `https://` públicas; los addons en `localhost` o red Docker interna se configuran vía `STREMIO_ADDON_URLS` en el servidor.
- **Sin caché de 24 h para URLs efímeras de addons Stremio:** los tokens de streams HTTP de addons suelen expirar en horas, así que `queryStremioAddonStreams` se consulta bajo demanda con timeout de `5 s` (no se persisten URLs efímeras en `tmdb_source_matches`).
- **Sin verificación de sesión compleja nueva:** reutilizar el estado de sesión existente de PocketBase / cookie `pb_auth` en todas las Server Actions de gestión y listado de addons, redactando las URLs privadas de `STREMIO_ADDON_URLS` antes de enviarlas al cliente.
- **Alcance de `behaviorHints.proxyHeaders.request`:** se reenvía `Referer` a través de los parámetros existentes del proxy; no se reenvían `Cookie` ni `Authorization` arbitrarios por query params para evitar ampliar la superficie del proxy.

---

## 7. Qué queda para la implementación y pruebas
- Pruebas unitarias con mocks (sin llamadas de red reales) cubriendo:
  1. `DEFAULT_HOSTER_EXTRACTORS` incluyendo `vidara`, `fastream`, `dropload`, `supervideo`; fallback de `gnula` resolviendo un embed `vidara.to` cuando `vdResolve` falta/falla (caso real `Dexter 8x08`); y `peliplayhd` resolviendo embeds no-fastream del pool compartido.
  2. `stremio-addon.store.ts`: CRUD SQLite, combinación con `STREMIO_ADDON_URLS`, y bloqueo SSRF de IPs privadas / `http://` desde UI.
  3. `stremio-addon.service.ts`: validación de `manifest.json`, armado de rutas `/stream/movie/tt...` y `/stream/series/tt...:8:8`, filtrado de `infoHash`/`externalUrl`/deprecados, priorización Latino > Español > Sub > Otro y 1080p > 720p, propagación de `proxyHeaders.request.Referer` y tolerancia a timeouts.
  4. `tmdb-source-resolver.service.ts`: fallback automático a Stremio addon cuando fallan proveedores locales + resolución manual desde *"Otras fuentes"* con `provider = "stremio:<id>"`.
- Verificación final: `npx tsc --noEmit`, `eslint` en archivos tocados, `npm test` completo, y prueba en vivo con **`Dexter 8x08` (`serie/tmdb--1405`)** confirmando que ahora sí reproduce limpio en Latino.
