# Diseño: Catálogo unificado con TMDB y resolución bajo demanda (Web primero)

**Fecha:** 2026-12-28
**Alcance inicial:** Web (`liss-tv`). La app SmartTV (`lisstv_smarttv`) queda para una segunda fase tras validar la experiencia en web.
**Estado:** Pendiente de aprobación del usuario.

---

## 1. Intención y por qué

Actualmente, tanto en la web como en `lisstv_smarttv`, el usuario debe elegir manualmente **un solo proveedor** en la barra superior (`poseidonhd`, `cinehdplus`, `seriesflix`, `lacartoons`, `latanime`, `pelis182`, `peliplayhd`). Esto genera tres problemas:
1. Fricción constante al saltar de catálogo en catálogo hasta encontrar algo disponible.
2. Si un título no reproduce en el proveedor activo, el usuario tiene que buscarlo de nuevo en otro.
3. Con 7 proveedores activos, la lista se vuelve confusa y difícil de mantener en la interfaz.

Además, existe un riesgo crítico al ocultar proveedores: **dos títulos distintos pueden compartir nombre o parecerse** (por ejemplo *Jumanji (1995)* vs *Jumanji: En la selva (2017)*, o *iCarly (2007)* vs *iCarly (2021)*). Confundirlos rompe la confianza en la plataforma.

## 2. Objetivos, no-objetivos y anti-objetivos

### Objetivos
- **Catálogo unificado y rápido:** `Inicio`, `Películas`, `Series`, `Búsqueda` y paginado consumen **TMDB API** (`es-MX`), sin golpear a los 7 proveedores al navegar.
- **Proveedores ocultos por defecto:** el usuario no tiene que elegir proveedor para descubrir contenido ni para darle Play.
- **Matching estricto y seguro:** al abrir un título o darle Play, el backend busca coincidencias en paralelo solo en proveedores compatibles, validando `imdb_id`/`tmdb_id` o `título normalizado + año + tipo`.
- **Caché persistente:** guardar en SQLite (`data/movies.db`) el mapeo `tmdb:<type>:<id> -> fuentes encontradas` con TTL para evitar búsquedas repetidas.
- **Escape hatch limpio:** botón discreto *"Otras fuentes"* en detalle/reproductor para elegir manualmente otra fuente cuando haya dudas o fallo.
- **Compatibilidad total:** no romper los enlaces antiguos (`pelicula/...`, `serie/...`) ni el contrato existente de `/api/v1/*` mientras se valida en web.

### No-objetivos (en esta fase)
- No modificar todavía `lisstv_smarttv` (se hará después de validar la web).
- No eliminar ninguno de los 7 proveedores actuales ni el soporte a enlaces legacy.
- No integrar motores P2P / torrents ni búsqueda vectorial (embeddings).
- No hacer un sincronizador masivo en background que scrapee todo el catálogo de los 7 proveedores.

### Anti-objetivos (qué haría fallar este diseño)
- **Falsos positivos en auto-play:** reproducir una película o serie distinta a la elegida solo porque el título se parece.
- **Paginado pesado:** consultar los 7 proveedores en paralelo al hacer scroll en Inicio/Películas/Series.
- **Exponer credenciales:** filtrar `TMDB_API_KEY` / `TMDB_READ_ACCESS_TOKEN` al cliente (`NEXT_PUBLIC_*`).

## 3. Restricciones

- **`AGENTS.md`:** TypeScript estricto (sin `any`, sin `@ts-ignore`), patrón Strategy intacto, errores tipados, pruebas unitarias con mocks (sin llamadas de red reales en `npm test`).
- **Variable de entorno nueva (requerida):** `TMDB_READ_ACCESS_TOKEN` (o `TMDB_API_KEY`) solo en servidor (`.env.local` / entorno de prod). Actualmente **no** está configurada en `.env.local`.
- **Estabilidad en prod (`169.58.149.45`):** TMDB es una API pública estándar sin Cloudflare challenge.

## 4. Enfoques considerados

| Enfoque | Descripción | Pros | Contras | Decisión |
| --- | --- | --- | --- | --- |
| **A. Filas por categoría** | Cada fila en Inicio lee 1–2 proveedores con carga perezosa; búsqueda paralela. | Ligero, sin API key nueva. | Posibles duplicados entre filas; sin paginado global único. | Descartado |
| **B. Índice SQLite + sync masivo TMDB** | Job periódico scrapea los 7 proveedores y los indexa por `tmdb_id`. | Navegación local en ms. | Sincronización pesada, mantenimiento alto, riesgo de bloqueo por scraping. | Descartado |
| **C. Híbrido sin TMDB** | Filas por categoría + matching estricto en `cross-provider.service.ts`. | Cambio pequeño. | Sigue dependiendo de scrapers para Inicio/búsqueda. | Descartado |
| **D. Catálogo TMDB + resolución bajo demanda con caché SQLite** | TMDB maneja descubrimiento/búsqueda/paginado; los 7 proveedores solo se consultan al abrir un título o darle Play, con matching estricto y caché en SQLite. | Experiencia tipo Netflix real, paginado fluido, cero scraping al navegar, proveedores ocultos, reutiliza `cross-provider.service.ts`. | Requiere `TMDB_API_KEY` / token gratuito; títulos muy específicos sin TMDB (caricaturas raras) necesitan acceso opcional o búsqueda directa. | **Elegido** |

## 5. Arquitectura y flujo de datos

```mermaid
flowchart LR
    U[Usuario Web] --> UI["Inicio / Películas / Series / Búsqueda"]
    UI --> TMDB["Servicio TMDB (Server)\nTMDB_READ_ACCESS_TOKEN"]
    UI --> D["Detalle (/pelicula/tmdb--... | /serie/tmdb--...)"]
    D --> TMDB
    D --> R["Resolver bajo demanda\n(cross-provider + caché SQLite)"]
    R -->|Cache hit| DB[(data/movies.db\ntmdb_source_matches)]
    R -->|Cache miss| P["7 proveedores compatibles\n(timeout 5s c/u)"]
    P --> M["Matching estricto\n(ID > Título+Año+Tipo)"]
    M --> DB
    M --> PL["Reproductor\nAuto-play high confidence +\n'Otras fuentes'"]
```

### 5.1 Módulo TMDB (`services/tmdb.service.ts`)
- Solo servidor (`import` prohibido en client components).
- Idioma por defecto: `es-MX` (fallback de sinopsis a `en-US` si viene vacía).
- Operaciones:
  - `getTrending(page)` / `getPopular(type, page)` / `discover(type, { genre, year, page })`
  - `searchMulti(query, page)` (solo `movie` y `tv`)
  - `getDetail(type, tmdbId)` (incluye `external_ids.imdb_id`, `original_title`, `title`, `release_date` / `first_air_date`, `seasons`, `genres`, `backdrop_path`, `poster_path`, `vote_average`, `overview`).
  - `getSeasonEpisodes(tmdbId, seasonNumber)` (títulos, sinopsis y stills de episodios en `es-MX`).
- Caché en memoria / `next: { revalidate }` (p. ej. 15 min listados, 1 h detalles) para no saturar TMDB.

### 5.2 Enlaces canónicos TMDB
- Película: `pelicula/tmdb--<tmdbId>`
- Serie: `serie/tmdb--<tmdbId>`
- El resto de rutas existentes (`ph--`, `pph--`, `sf--`, `lc--`, `la--`, etc.) siguen funcionando igual para *Continuar viendo*, *Mi lista* y enlaces guardados.

### 5.3 Matching estricto (`services/cross-provider.service.ts`)
Reemplazar/extender `scoreTitleMatch` con una función de clasificación por niveles de confianza:

1. **`high` (elegible para auto-play automático):**
   - Coincide `imdb_id` o `tmdb_id` cuando el proveedor lo expone, **y** coincide `type` (`movie`/`serie`).
   - **O** coincide el título normalizado exacto (`=== 1.0`, contra `title` **o** `originalTitle`) **y** coincide `type` **y** el año difiere en `<= 1` (o ambos coinciden exactos cuando el candidato trae año).
2. **`medium` (solo en selector *"Otras fuentes"*, nunca auto-play ciego):**
   - Similitud de tokens `>= 0.72`, mismo `type`, y año compatible (`<= 1`) o ausente en el candidato.
3. **`rejected`:**
   - Diferente `type` (`movie` vs `serie`).
   - Año explícito del candidato con diferencia `>= 2` años respecto a TMDB (evita mezclar *Jumanji 1995* con *Jumanji 2017* o *iCarly 2007* con *iCarly 2021*).

### 5.4 Caché SQLite de fuentes (`tmdb_source_matches`)
Tabla nueva en `data/movies.db` (reutilizando la infraestructura SQLite existente):
- `canonical_key` (`TEXT`, p. ej. `movie:550` o `tv:1234`)
- `provider` (`TEXT`)
- `link` (`TEXT`)
- `title` (`TEXT`)
- `year` (`TEXT`)
- `confidence` (`TEXT`: `'high' | 'medium'`)
- `match_reason` (`TEXT`: `'imdb_id' | 'tmdb_id' | 'title_year' | 'fuzzy'`)
- `updated_at` (`INTEGER`, TTL p. ej. 24 h para hits, 15 min para negativos)

Cuando el usuario abre un título `tmdb--...`:
- Si hay caché vigente, se muestra al instante.
- Si no, se buscan en paralelo **solo los proveedores habilitados que soportan ese `type`** (`perProviderTimeoutMs: 5000`).
- Al darle Play a una película o episodio `S x E`, se intenta primero la fuente `high` mejor posicionada (o la que el usuario eligió en *"Otras fuentes"*). Si falla la extracción o salud HLS, se prueba automáticamente la siguiente fuente `high`.

### 5.5 Cambios de UI / UX en Web
- **Navbar:** ocultar el selector global de proveedor (`ProviderSelector`) del flujo principal cuando el modo catálogo TMDB está activo (puede quedar como opción secundaria en `/profile` o toggle "Explorar por proveedor" para nichos sin TMDB como caricaturas clásicas).
- **Inicio / Películas / Series / Búsqueda:** 100% alimentados por TMDB con pósters de alta resolución, backdrops reales, calificaciones y paginado limpio.
- **Detalle (`/pelicula/tmdb--<id>` y `/serie/tmdb--<id>`):** metadata inmediata de TMDB + indicador discreto de disponibilidad (*"Disponible"* / *"Buscando fuentes..."* / *"Sin fuentes encontradas"*) y botón *"Otras fuentes"* con lista de alternativas (mostrando nombre de fuente, año, título encontrado y nivel de coincidencia).
- **Reproductor:** reproduce automáticamente la mejor fuente `high`, hace fallback silencioso a otras `high` si falla, y expone *"Otras fuentes"* dentro del panel de controles.

## 6. Qué queda abierto para la implementación / fases futuras
- **Configuración de `TMDB_READ_ACCESS_TOKEN`** (o `TMDB_API_KEY`) en `.env.local` y en producción antes de probar en vivo.
- **Fase 2 (`lisstv_smarttv`):** una vez validada la web, exponer estos mismos endpoints en `/api/v1/*` (`catalog`, `detail`, `stream` aceptando `tmdb--<id>`) para migrar la app de TV sin duplicar lógica.
- **Prioridad de proveedores:** mantener un orden simple configurable (por ejemplo priorizando proveedores más estables en prod) sin acoplar la UI a nombres concretos.
