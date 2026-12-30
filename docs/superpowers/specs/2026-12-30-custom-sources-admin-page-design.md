# Diseño: Panel Protegido `/fuentes` + Calidad Real + Previsualización

**Fecha:** 2026-12-30
**Estado:** Pendiente de aprobación
**Contexto:** Reemplaza el modal `CustomSourcesModal` (que se desbordaba dentro de `HeroBackdrop` y resultaba estrecho para administrar fuentes, ver calidades y previsualizar videos) por una pantalla dedicada, protegida y responsive (`/fuentes`) que permite administrar globalmente todas las fuentes personalizadas del catálogo TMDB.

---

## 1. Intención y Objetivos

### Por qué
- El modal anterior quedaba recortado dentro de `<section className="overflow-hidden">` en `HeroBackdrop.tsx` y concentraba demasiadas tareas (selector de episodios, pegado de enlaces, búsqueda en OK.ru y gestión de lista).
- Antes de guardar un enlace de OK.ru u otro hoster, el usuario necesita **conocer la calidad disponible (`360p`/`480p`/`720p`/`1080p`)**, poder **filtrar resultados de baja calidad**, y **previsualizar el video** (confirmar idioma/audio/imagen) antes de agregarlo.
- Administrar desde el teléfono requiere espacio limpio, búsqueda integrada de títulos TMDB, selector real de temporadas/episodios para series, y una biblioteca global de todo lo guardado.

### Objetivos
1. **Ruta protegida `/fuentes` (responsive móvil + desktop):**
   - Acceso protegido en el servidor con PocketBase (`canManageCustomSources`): sin sesión redirige a `/login`; autenticado sin permiso (`CUSTOM_SOURCES_ADMIN_EMAILS`) muestra vista 403 limpia.
   - En móvil (`< lg`): pestañas superiores (`Agregar / Editar` y `Biblioteca (N)`), controles táctiles cómodos sin desbordamientos horizontales y margen inferior seguro (`pb-24`) para la barra móvil.
   - En desktop (`>= lg`): layout de 2 columnas (izquierda: buscador TMDB, selector de episodio en series y biblioteca global; derecha: previsualización, formulario de enlace/idioma, búsqueda OK.ru con filtro de calidad y fuentes del título/episodio activo).
2. **Calidad real visible y filtrable antes de guardar:**
   - OK.ru: extraer todas las calidades desde `flashvars.metadata.videos[].name` (`mobile`→`144p`, `lowest`→`240p`, `low`→`360p`, `sd`→`480p`, `hd`→`720p`, `full`→`1080p`, `quad`→`1440p`, `ultra`→`2160p`), calculando `maxQualityHeight` y `availableQualities`.
   - Otros hosters / `.m3u8` directos (y OK.ru cuando `videos[]` venga vacío): leer etiquetas `#EXT-X-STREAM-INF` (`RESOLUTION=WxH`) del master playlist para obtener `maxQualityHeight` y `availableQualities`.
   - Guardar `max_quality_height` y `available_qualities` en SQLite `custom_sources` (migración idempotente sin pérdida de datos) y mostrar el badge de calidad tanto en `/fuentes` como en las tarjetas de alternativas (Web y Smart TV).
   - Filtro de calidad mínima (`Todas`, `≥ 480p`, `≥ 720p`, `1080p+`) en las sugerencias de *"Buscar en OK.ru"* + mayor prioridad en el ranking a resoluciones altas (`1080p`/`720p`) y penalización a `≤ 360p`.
3. **Previsualización real antes de guardar:**
   - Botón **Previsualizar** tanto para cualquier enlace pegado manualmente como para cada sugerencia de *"Buscar en OK.ru"*.
   - Reproduce un reproductor compacto (`aspect-video`) usando `hls.js` (ya instalado en `package.json`, con fallback nativo HLS en Safari y `<video>` directo para MP4) apuntando al proxy real `/api/video/m3u8` o `/api/video`. Así se verifica **audio, idioma, calidad real y compatibilidad con Web y Smart TV**.
   - Incluye un toggle secundario **"Ver en iframe OK.ru"** cuando el origen es OK.ru, para inspección instantánea sin esperar extracción HLS.
4. **Soporte real de series desde TMDB:**
   - Al elegir una serie (desde el buscador TMDB de `/fuentes` o vía query params `?type=serie&tmdbId=...`), se cargan sus temporadas y episodios reales con `getTmdbDetail`.
   - Selector de temporada + lista de episodios con indicador verde (`✓ N`) de cuántos enlaces personalizados ya tiene cada episodio, calculado en una sola consulta SQLite.
5. **Biblioteca global de fuentes guardadas:**
   - Listado de todas las fuentes guardadas en `custom_sources` con metadata snapshot (`media_title`, `media_year`, `poster_url`, `max_quality_height`) para renderizar sin llamadas extra a TMDB.
   - Buscador por texto, filtro por tipo (`Todas` / `Películas` / `Series`) y filtro por calidad mínima, con acciones rápidas: **Editar título/episodio**, **Abrir ficha**, **Previsualizar** y **Eliminar**.
6. **Puntos de entrada limpios (sin modal roto):**
   - `HeroBackdrop.tsx` (`CustomSourcesButton`): enlaza directo a `/fuentes?type=...&tmdbId=...`.
   - `PlayerView.tsx` + `AlternateProvidersPanel.tsx`: `+ Agregar fuente` navega a `/fuentes?type=...&tmdbId=...&season=...&episode=...`.
   - `ProfileView.tsx`: tarjeta compacta **"Mis fuentes"** (junto a `StremioAddonsCard`, visible solo si `allowed`) enlazando a `/fuentes`.
   - Se retira `CustomSourcesModal.tsx` para evitar código muerto y duplicación.

### No-objetivos y Anti-objetivos
- **No-objetivo:** No modificar el APK de Smart TV (las fuentes guardadas y su etiqueta de calidad ya fluyen por `/api/v1/alternatives` y `/api/v1/stream`).
- **No-objetivo:** No agregar nuevas dependencias npm (`hls.js`, `lucide-react`, `better-sqlite3` ya están instalados).
- **Anti-objetivo:** Nunca ejecutar búsquedas en DuckDuckGo/OK.ru automáticamente al abrir `/fuentes` o al navegar; solo bajo clic explícito en **Buscar en OK.ru**, y nunca evadir CAPTCHAs.
- **Anti-objetivo:** Nunca romper protección SSRF: tanto `previewCustomSourceInput` como `validateAndProbeCustomSource` y `resolveCustomSourceStream` reutilizan `createSafePublicFetch` (`redirect: "manual"`) y validación DNS pública.

---

## 2. Enfoques Considerados

### Enfoque A (Elegido): Panel completo `/fuentes` + calidad real + previsualización por proxy HLS/MP4 (con toggle a `<iframe>` OK.ru)
- **Cómo funciona:** Pantalla protegida `/fuentes` con buscador TMDB, selector real de temporadas/episodios, biblioteca global persistida con snapshot de título/póster/calidad, extracción de resoluciones reales de OK.ru y `.m3u8`, y reproductor inline `hls.js` sobre `/api/video/m3u8` + toggle opcional a `<iframe src="https://ok.ru/videoembed/...">`.
- **Ventajas:** Resuelve el desbordamiento de raíz, comodísimo en móvil, valida el pipeline real de Web y Smart TV antes de guardar, muestra calidades reales y evita errores de episodio en series.
- **Trade-off:** Previsualizar vía proxy toma ~1–2 s por extracción (mitigado por el toggle opcional a iframe de OK.ru cuando se quiere hojear rápido).

### Enfoque B (Descartado): Previsualización solo por `<iframe>` externo + lista plana sin selector de episodios TMDB
- **Por qué no encaja:** No soporta previsualización de `.m3u8`/`.mp4` ni hosters que bloquean `iframe`, expone anuncios externos, no confirma que `/api/video/m3u8` funcione en Smart TV, y obliga a recordar números de temporada/episodio a mano.

---

## 3. Arquitectura y Contratos

### 3.1 Migración SQLite (`services/custom-source.store.ts`)
Migración idempotente vía `PRAGMA table_info(custom_sources)` agregando columnas nuevas si no existen (registros existentes siguen funcionando con valores por defecto):
- `max_quality_height INTEGER` (nullable; ej. `720`, `1080`)
- `available_qualities TEXT NOT NULL DEFAULT '[]'` (JSON array ordenado ascendente, ej. `["360p","480p","720p","1080p"]`)
- `media_title TEXT NOT NULL DEFAULT ''`
- `media_year TEXT NOT NULL DEFAULT ''`
- `poster_url TEXT NOT NULL DEFAULT ''`

Nuevas funciones en el store:
- `listAllCustomSources(filters?: { search?: string; mediaType?: MediaType; minQualityHeight?: number }, options?: CustomSourceStoreOptions): CustomSourceRecord[]` — ordena por `created_at DESC`, filtrando por coincidencia en `media_title` / `video_title` / `label` / `host_name` / `source_url`, `mediaType` y `max_quality_height >= minQualityHeight`.
- `getCustomSourceCountsByEpisode(tmdbId: number, options?: CustomSourceStoreOptions): Record<string, number>` — devuelve mapa `"${season}:${episode}" -> count` para `media_type = 'serie'`.

### 3.2 Extracción de Calidad (`okru.extractor.ts`, `custom-source.service.ts`, `okru-search.service.ts`)
- **`okru.extractor.ts`:**
  - Mapeo explícito: `mobile: 144`, `lowest: 240`, `low: 360`, `sd: 480`, `hd: 720`, `full: 1080`, `quad: 1440`, `ultra: 2160`.
  - `OkRuVideoMetadata` suma `maxQualityHeight: number | null` y `availableQualities: string[]`.
- **Parser de resoluciones HLS (`parseHlsMasterQualities(manifestText: string)`):**
  - Lee `RESOLUTION=(\d+)x(\d+)` de líneas `#EXT-X-STREAM-INF`, normaliza alturas estándar (`<= 240`→`240p`, `360p`, `480p`, `720p`, `1080p`, `1440p`, `2160p`), deduplica y ordena ascendente.
- **`custom-source.service.ts`:**
  - `ValidatedCustomSource` suma `maxQualityHeight: number | null` y `availableQualities: string[]`.
  - Nueva función `previewCustomSourceInput(rawInput: string, deps?: CustomSourceServiceDeps): Promise<CustomSourcePreview>` que valida SSRF, sondea salud y devuelve la URL proxificada (`/api/video/m3u8?...` o `/api/video?...`), `okRuEmbedUrl: string | null`, `videoTitle`, `durationSeconds`, `maxQualityHeight`, `availableQualities` sin escribir en SQLite.
  - Al sondear un HLS (directo, hoster u OK.ru sin `videos[]`), si `maxQualityHeight === null`, realiza un fetch seguro del master manifest (o reutiliza el texto ya leído) para extraer `RESOLUTION=...`.
- **`okru-search.service.ts`:**
  - `OkRuSuggestion` suma `maxQualityHeight: number | null` y `availableQualities: string[]`.
  - `scoreSuggestion` ajusta puntaje por calidad (`>= 1080`: `+20`, `>= 720`: `+12`, `>= 480`: `+4`, `<= 360`: `-15`).
  - Se conserva el filtrado por calidad mínima en la UI (`Todas`, `≥ 480p`, `≥ 720p`, `1080p+`) para no repetir peticiones a DuckDuckGo al cambiar el filtro.
- **`tmdb-source-resolver.service.ts`:**
  - `mapCustomSourcesToAlternatives` antepone `${record.maxQualityHeight}p · ` al título de la tarjeta si existe `maxQualityHeight` y no está ya en `record.label` (ej. `"1080p · OK.ru · Latino"`).

### 3.3 Manager y Server Actions (`services/custom-source.manager.ts`, `app/actions/custom-sources.ts`)
Nuevas operaciones autenticadas (todas exigen `canManageCustomSources(token)`):
- `previewCustomSourceForManager(token, rawInput)` → `previewCustomSourceAction(rawInput)`
- `listAllCustomSourcesForManager(token, filters)` → `listAllCustomSourcesAction(filters)`
- `getCustomSourceEpisodeCountsForManager(token, tmdbId)` → `getCustomSourceEpisodeCountsAction(tmdbId)`
- `searchTmdbForCustomSourcesManager(token, query)` → `searchTmdbForCustomSourcesAction(query)` (usa `getTmdbCatalog({ search: query, page: 1 })`)
- `getTmdbTargetForCustomSourcesManager(token, type, tmdbId)` → `getTmdbTargetForCustomSourcesAction(type, tmdbId)` (usa `getTmdbDetail` y devuelve título, año, póster, duración en minutos, temporadas/episodios y conteo de fuentes por episodio en una sola respuesta)
- `addCustomSourceForManager` acepta además `mediaTitle?`, `mediaYear?`, `posterUrl?` y persiste `maxQualityHeight` y `availableQualities` devueltos por `validateAndProbe`.

### 3.4 Ruta `/fuentes` y Componentes UI
- **`app/fuentes/page.tsx`** (Server Component):
  - Valida sesión con `cookies()` + `canManageCustomSources(token)`.
  - Si no hay cookie/token válido → `redirect("/login")`.
  - Si hay sesión pero `!allowed` → pantalla 403 limpia con enlace a `/`.
  - Lee `searchParams` (`type`, `tmdbId`, `season`, `episode`, `tab`) y carga `initialLibrary = listAllCustomSources()` + (si viene `tmdbId`) el detalle inicial de TMDB en servidor para render inmediato.
- **`components/fuentes/SourcePreviewPlayer.tsx`** (`"use client"`):
  - Reproductor compacto `aspect-video` con `hls.js` para `mediaType === "hls"` (con cleanup estricto de instancia `Hls` al desmontar/cambiar URL y soporte nativo Safari) y `<video controls>` directo para `mp4`.
  - Encabezado con badges de calidad (`1080p`, lista de calidades disponibles), duración (`93 min`), título detectado y botón opcional **"Cambiar a iframe OK.ru"** / **"Volver al reproductor"** cuando `okRuEmbedUrl` existe.
  - Botón directo **"Guardar esta fuente"** si la vista previa proviene de un enlace aún no guardado.
- **`components/fuentes/CustomSourcesAdminClient.tsx`** (`"use client"`):
  - **Móvil (`< lg`):** pestañas `Agregar / Editar` y `Biblioteca (N)` sticky bajo el Navbar; cero desbordamiento horizontal; botones de tamaño táctil cómodo.
  - **Desktop (`>= lg`):** grid de 2 columnas (`lg:grid-cols-12`: 5 cols buscador TMDB / episodios / biblioteca, 7 cols editor + preview + OK.ru + fuentes del título).
  - Buscador TMDB con debounce (350 ms) + tarjetas compactas con póster, año y tipo (`Película` / `Serie`).
  - En series: píldoras de temporada (`T1`, `T2`, ...) + lista scrollable de episodios con número (`8x08`), nombre y badge verde (`✓ 1`) cuando ya tiene fuentes guardadas.
  - Editor de enlace: input inteligente (URL o `<iframe>`), píldoras de idioma (`Latino`, `Español`, `Sub`, `Original`), botón **Previsualizar** y botón **Probar y guardar**.
  - Sección *"Buscar en OK.ru"*: botón explícito **Buscar en OK.ru** + píldoras de filtro de calidad (`Todas`, `≥ 480p`, `≥ 720p`, `1080p+`), mostrando en cada fila badge de calidad máxima (verde para `≥ 720p`, ámbar para `480p`, gris/rojo para `≤ 360p`), duración, título, botón **Previsualizar (`👁`)** y **Usar (`+`)**.
  - Biblioteca global: búsqueda instantánea, filtros por tipo y calidad mínima, tarjetas con póster, título + `T#E#`, calidad, idioma, host, botón **Abrir** (selecciona ese título/episodio en el editor), **Previsualizar** y **Eliminar**.
- **Integración de accesos:**
  - `components/ui/CustomSourcesButton.tsx`: cambia de modal a `<Link href={...}>` apuntando a `/fuentes?type=...&tmdbId=...` (mantiene el check `canManageCustomSourcesAction`).
  - `components/PlayerView.tsx`: `+ Agregar fuente` navega con `router.push("/fuentes?...")` pasando `type`, `tmdbId`, `season`, `episode` cuando aplique.
  - `components/ui/ProfileView.tsx`: nueva tarjeta compacta `CustomSourcesProfileCard` junto a `StremioAddonsCard` (solo visible si `allowed`) enlazando a `/fuentes`.
  - Se elimina `components/ui/CustomSourcesModal.tsx`.

---

## 4. Decisiones Delegadas al Implementador
- Detalles exactos de clases Tailwind, espaciados y animaciones dentro de la paleta del proyecto (`#090a0c`, `#131519`, `#e50914`, texto blanco/gris).
- Debounce exacto del buscador TMDB (300–400 ms) y límite de resultados mostrados (ej. 8–10 ítems).
- Backfill opcional o fallback visual (`TMDB #33217`) para fuentes guardadas antes de esta migración que tengan `media_title === ""`.

---

## 5. Criterios de Verificación
- Pruebas unitarias (sin HTTP en vivo):
  1. Migración idempotente de `custom_sources` sobre una BD antigua sin las 5 columnas nuevas + `listAllCustomSources` con filtros + `getCustomSourceCountsByEpisode`.
  2. Extracción de `maxQualityHeight` y `availableQualities` en `OkRuExtractor` (`videos[]`) y en `parseHlsMasterQualities` (`#EXT-X-STREAM-INF`).
  3. `previewCustomSourceInput` con SSRF bloqueado, OK.ru retornando `streamUrl` + `okRuEmbedUrl` + calidad sin insertar en SQLite.
  4. `searchOkRuSuggestions` devolviendo `maxQualityHeight`/`availableQualities` y priorizando `1080p`/`720p` sobre `360p`.
  5. Nuevas acciones del manager (`preview`, `listAll`, `episodeCounts`, `searchTmdb`, `getTmdbTarget`) rechazando no autenticados y no-admins.
- `npx tsc --noEmit` con 0 errores, `npx eslint` en todos los archivos tocados con 0 errores, y suite completa `npm test` 100% en verde.
