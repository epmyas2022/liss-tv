# Catálogo Unificado con TMDB (Web) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reemplazar el flujo principal basado en selector manual de proveedor en la web por un catálogo unificado de **TMDB** (`es-MX`), ocultando los 7 proveedores detrás de resolución bajo demanda con **matching estricto** (`imdb_id`/`tmdb_id` > título exacto + año ±1 + tipo) y caché en SQLite.

**Architecture:** Un servicio server-side `services/tmdb.service.ts` alimenta `Inicio`, `Películas`, `Series`, `Búsqueda` y `Detalle` usando enlaces canónicos `pelicula/tmdb--<id>` y `serie/tmdb--<id>`. Al abrir un título o reproducirlo, un resolver en `services/tmdb-source-resolver.service.ts` consulta caché en SQLite (`tmdb_source_matches` dentro de `data/movies.db`) y, si no hay caché vigente, busca en paralelo solo en proveedores compatibles con timeout de 5s c/u usando el clasificador estricto `classifyProviderMatch`. La UI de web oculta `ProviderSelector` del flujo principal y expone un panel discreto *"Otras fuentes"* en detalle/reproductor.

**Tech Stack:** Next.js App Router, TypeScript (`strict`), `better-sqlite3`, TMDB API v3 (`TMDB_READ_ACCESS_TOKEN` / `TMDB_API_KEY`), Node built-in test runner (`node --import ./tests/register.mjs --test`).

**Spec:** [2026-12-28-tmdb-unified-catalog-design.md](../specs/2026-12-28-tmdb-unified-catalog-design.md)

## Global Constraints

- `AGENTS.md`: TypeScript `strict`, cero `any`, cero `@ts-ignore`, sin `catch` vacíos, nombres de código en inglés y respuestas al usuario en español.
- `TMDB_READ_ACCESS_TOKEN` y `TMDB_API_KEY` son estrictamente server-side (nunca `NEXT_PUBLIC_*` ni en respuestas al cliente).
- No romper enlaces existentes (`ph--`, `pph--`, `sf--`, `lc--`, `la--`, `pelis182`) ni el contrato `/api/v1/*`.
- No modificar `lisstv_smarttv` en esta fase.
- Todos los tests unitarios deben mockear `fetch` / drivers (cero llamadas de red reales en `npm test`).

## Review Focus

1. **Títulos iguales con distinto año (*Jumanji 1995* vs *Jumanji 2017* o *iCarly 2007* vs *iCarly 2021*):** debe clasificar como `rejected` cuando la diferencia de año sea `>= 2`.
2. **Tipo cruzado (película vs serie con el mismo nombre):** nunca debe hacer match ni auto-play entre `movie` y `serie`.
3. **Fallback de sinopsis vacía en `es-MX`:** si TMDB devuelve `overview: ""` en `es-MX`, `getDetail` debe intentar fallback a `en-US` sin lanzar error si falla.
4. **Caché negativa de TTL corto (15 min) vs positiva (24 h):** si un título no tuvo fuentes hace 20 min, debe reintentarse; si sí tuvo hace 1 h, debe servir desde SQLite sin consultar proveedores.
5. **Reproducción de episodio en serie TMDB cuando la mejor fuente `high` falla:** debe intentar automáticamente la siguiente fuente `high` antes de devolver error, y nunca hacer auto-play de una fuente `medium`.

---

## Estructura de archivos

- **Crear:**
  - `services/tmdb.service.ts` — cliente server-side TMDB (`es-MX`) con caché en memoria / revalidation y mapeo al modelo de dominio (`MediaItem`, `Movies`, `StoredMovie`).
  - `services/tmdb-source-cache.store.ts` — tabla `tmdb_source_matches` en `data/movies.db` (`getCachedTmdbSources`, `saveTmdbSources`, `clearExpiredTmdbSources`).
  - `services/tmdb-source-resolver.service.ts` — orquestador bajo demanda (`resolveTmdbSources`, `resolveTmdbStream`) con matching estricto + caché SQLite + fallback automático entre fuentes `high`.
  - `tests/services/tmdb.service.test.ts` — pruebas unitarias de `tmdb.service.ts` (mock `fetch`).
  - `tests/services/tmdb-source-resolver.test.ts` — pruebas unitarias de matching estricto, caché SQLite y fallback entre fuentes `high`.
- **Modificar:**
  - `services/cross-provider.service.ts` — agregar `MatchConfidence`, `MatchReason`, `classifyProviderMatch(...)` y soportar `originalTitle`, `year`, `imdbId`, `tmdbId` en `FindAlternateProvidersInput`.
  - `utils/navigation.ts` — reconocer enlaces `tmdb--<id>` en `inferProviderFromLink` (devolver `"tmdb"` para desviar a los helpers TMDB en server actions sin acoplar UI).
  - `app/actions/movie.ts` — enrutar `getAllMovies`, `getDetails`, `getMovieUrl` a TMDB cuando esté habilitado (`isTmdbConfigured()`) o cuando el enlace sea `tmdb--<id>`, manteniendo compatibilidad total con enlaces legacy.
  - `components/layout/Navbar.tsx` — ocultar `ProviderSelector` de la barra principal (solo visible si se activa el toggle/ruta de modo proveedor o en `/profile`).
  - `components/PlayerView.tsx` — asegurar que el escape hatch *"Otras fuentes"* muestre año y nivel de coincidencia (`high`/`medium`) para los enlaces `tmdb--`.
  - `tests/services/cross-provider.test.ts` (crear si no existe o extender tests existentes) — cubrir `classifyProviderMatch`.

---

### Task 1: Servicio TMDB server-side (`services/tmdb.service.ts`)

**Files:**
- Create: `services/tmdb.service.ts`
- Test: `tests/services/tmdb.service.test.ts`

**Interfaces:**
- Produces:
  - `TMDB_LINK_PREFIX = "tmdb--"`
  - `TmdbError` (con `statusCode?: number`)
  - `isTmdbConfigured(): boolean`
  - `parseTmdbLink(link: string): { type: "movie" | "serie"; tmdbId: number } | null`
  - `formatTmdbLink(type: "movie" | "serie", tmdbId: number): string`
  - `getTmdbCatalog(options?: { search?: string; filter?: string; page?: number }, deps?: { fetchFn?: typeof fetch }): Promise<Movies>`
  - `getTmdbDetail(type: "movie" | "serie", tmdbId: number, deps?: { fetchFn?: typeof fetch }): Promise<Omit<StoredMovie, "link" | "updatedAt">>`
  - `getTmdbSeasonEpisodes(tmdbId: number, seasonNumber: number, seriesTitle?: string, deps?: { fetchFn?: typeof fetch }): Promise<Season>`

- [ ] **Step 1: Escribir tests fallidos** en `tests/services/tmdb.service.test.ts`:
  - `parseTmdbLink` y `formatTmdbLink` para `pelicula/tmdb--550` y `serie/tmdb--1396`.
  - `getTmdbCatalog` mapea `trending/all/week`, `movie/popular`, `tv/popular` y `search/multi` (filtrando `person`) al tipo `Movies` con póster `https://image.tmdb.org/t/p/w500/...`, `rating` con 1 decimal y `year`.
  - `getTmdbDetail` mapea `external_ids.imdb_id`, `original_title`/`original_name`, `tags` (máximo 4) y hace fallback a `en-US` cuando `overview` en `es-MX` está vacío.
  - `getTmdbSeasonEpisodes` mapea episodios con link `serie/tmdb--<id>#s<season>-e<ep>` y `context: { tmdbId, season, episode, type: "serie" }`.
- [ ] **Step 2: Ejecutar test y verificar fallo (RED)**
  Run: `node --import ./tests/register.mjs --test tests/services/tmdb.service.test.ts`
- [ ] **Step 3: Implementar `services/tmdb.service.ts`**
  Usar `TMDB_READ_ACCESS_TOKEN` (header `Authorization: Bearer ...`) o fallback a query `api_key=TMDB_API_KEY`. Incluir `next: { revalidate: 900 }` en listados y `3600` en detalles (solo cuando sea `fetch` nativo de Next). Nunca exponer tokens en logs ni errores.
- [ ] **Step 4: Ejecutar test y verificar PASS (GREEN)**
  Run: `node --import ./tests/register.mjs --test tests/services/tmdb.service.test.ts`

---

### Task 2: Clasificador estricto de matching (`services/cross-provider.service.ts`)

**Files:**
- Modify: `services/cross-provider.service.ts`
- Test: `tests/services/cross-provider-matching.test.ts`

**Interfaces:**
- Produces:
  - `export type MatchConfidence = "high" | "medium" | "rejected";`
  - `export type MatchReason = "imdb_id" | "tmdb_id" | "title_year" | "fuzzy" | "type_mismatch" | "year_mismatch" | "low_score";`
  - `export interface MatchClassification { confidence: MatchConfidence; reason: MatchReason; score: number; }`
  - `export function classifyProviderMatch(target: { title: string; originalTitle?: string; year?: string | number; type?: MediaType; imdbId?: string; tmdbId?: string | number }, candidate: { title: string; year?: string | number; type?: MediaType; context?: Record<string, unknown> | null }): MatchClassification`
  - Extender `AlternateProviderMatch` con `confidence?: MatchConfidence` y `matchReason?: MatchReason`.
  - Extender `FindAlternateProvidersInput` con `originalTitle?: string`, `year?: string | number`, `imdbId?: string`, `tmdbId?: string | number`.

- [ ] **Step 1: Escribir tests fallidos** en `tests/services/cross-provider-matching.test.ts`:
  - `imdb_id` igual + mismo `type` -> `{ confidence: "high", reason: "imdb_id" }`.
  - `tmdb_id` igual + mismo `type` -> `{ confidence: "high", reason: "tmdb_id" }`.
  - Título normalizado exacto (o `originalTitle`) + año ±1 + mismo `type` -> `{ confidence: "high", reason: "title_year" }`.
  - *Jumanji (1995)* vs *Jumanji (2017)* -> `{ confidence: "rejected", reason: "year_mismatch" }`.
  - *iCarly (2007)* vs *iCarly (2021)* -> `{ confidence: "rejected", reason: "year_mismatch" }`.
  - Película vs Serie con mismo título y año -> `{ confidence: "rejected", reason: "type_mismatch" }`.
  - Similitud alta (`>= 0.72`) con año compatible o ausente -> `{ confidence: "medium", reason: "fuzzy" }`.
- [ ] **Step 2: Ejecutar test y verificar fallo (RED)**
  Run: `node --import ./tests/register.mjs --test tests/services/cross-provider-matching.test.ts`
- [ ] **Step 3: Implementar `classifyProviderMatch` y conectarlo a `findAlternateProviders` en `services/cross-provider.service.ts`**
  Mantener compatibilidad hacia atrás con llamadas existentes de `findAlternateProviders` que no pasen `year`/`imdbId`/`tmdbId`.
- [ ] **Step 4: Ejecutar tests y verificar PASS (GREEN)**
  Run: `node --import ./tests/register.mjs --test tests/services/cross-provider-matching.test.ts tests/api/v1-routes.test.ts`

---

### Task 3: Caché SQLite y resolver bajo demanda para TMDB

**Files:**
- Create: `services/tmdb-source-cache.store.ts`
- Create: `services/tmdb-source-resolver.service.ts`
- Test: `tests/services/tmdb-source-resolver.test.ts`

**Interfaces:**
- Consumes: `classifyProviderMatch`, `findAlternateProviders`, `resolveAlternateStream` de `services/cross-provider.service.ts`; `getTmdbDetail` de `services/tmdb.service.ts`.
- Produces:
  - `tmdb-source-cache.store.ts`:
    - `getCachedTmdbSources(canonicalKey: string): CachedTmdbSourceRecord[] | null` (TTL: 24 h para positivos, 15 min para lista vacía).
    - `saveTmdbSources(canonicalKey: string, sources: CachedTmdbSourceRecord[]): void`
  - `tmdb-source-resolver.service.ts`:
    - `resolveTmdbSources(target: { type: "movie" | "serie"; tmdbId: number; title: string; originalTitle?: string; year?: string; imdbId?: string }, deps?: CrossProviderDeps & { cache?: ... }): Promise<AlternateProviderMatch[]>`
    - `resolveTmdbStream(input: { type: "movie" | "serie"; tmdbId: number; season?: number; episode?: number; preferredProvider?: string; preferredLink?: string }, deps?: ...): Promise<Url>`

- [ ] **Step 1: Escribir tests fallidos** en `tests/services/tmdb-source-resolver.test.ts`:
  - Cache hit dentro de 24 h no vuelve a consultar proveedores.
  - Cache negativa dentro de 15 min retorna `[]` sin consultar; después de 15 min reintenta.
  - `resolveTmdbStream` hace fallback automático a la **segunda fuente `high`** si la primera falla.
  - `resolveTmdbStream` **nunca** hace auto-play de una fuente `medium` (lanza error tipado si no hay `high` funcional y no se indicó `preferredProvider`).
- [ ] **Step 2: Ejecutar test y verificar fallo (RED)**
- [ ] **Step 3: Implementar `tmdb-source-cache.store.ts` y `tmdb-source-resolver.service.ts`**
  Usar la misma DB SQLite (`data/movies.db`) con `CREATE TABLE IF NOT EXISTS tmdb_source_matches (...)`. Permitir inyectar una DB en memoria (`:memory:`) o fake cache en tests.
- [ ] **Step 4: Ejecutar test y verificar PASS (GREEN)**
  Run: `node --import ./tests/register.mjs --test tests/services/tmdb-source-resolver.test.ts`

---

### Task 4: Integración en Web (`app/actions/movie.ts`, `utils/navigation.ts`, `Navbar.tsx`)

**Files:**
- Modify: `utils/navigation.ts`
- Modify: `app/actions/movie.ts`
- Modify: `components/layout/Navbar.tsx`
- Modify: `components/PlayerView.tsx` (mostrar año y badge de coincidencia en *"Otras fuentes"* si viene en `alternatives`)

- [ ] **Step 1: Actualizar `utils/navigation.ts`** para que `inferProviderFromLink` devuelva `"tmdb"` ante enlaces `tmdb--<id>`.
- [ ] **Step 2: Actualizar `app/actions/movie.ts`**:
  - En `getAllMovies(search, filter, page)`: si `isTmdbConfigured()` es `true`, usar `getTmdbCatalog({ search, filter, page })`.
  - En `getDetails(link, providerId)`: si `parseTmdbLink(link)` no es `null`, usar `getTmdbDetail(type, tmdbId)` (y cargar temporadas si es serie).
  - En `getMovieUrl(link, options)`: si `parseTmdbLink(link)` no es `null`, usar `resolveTmdbStream(...)`.
  - En `findAlternateProvidersAction(input)`: si `input` trae `tmdbId` o se puede deducir, delegar a `resolveTmdbSources(...)`.
- [ ] **Step 3: Ocultar `ProviderSelector` del flujo principal en `components/layout/Navbar.tsx`** cuando el modo catálogo TMDB está activo (sin borrar el componente por si se usa en `/profile` o en una segunda vista).
- [ ] **Step 4: Verificación completa**:
  - `npx tsc --noEmit` -> exit `0`
  - `npx eslint` sobre todos los archivos nuevos y modificados -> `0` errores
  - `npm test` -> todos los tests pasando
  - Smoke test en vivo contra TMDB + `resolveTmdbSources` / `resolveTmdbStream` (usando `.env.local` y el proxy/IP de prod `169.58.149.45`).
