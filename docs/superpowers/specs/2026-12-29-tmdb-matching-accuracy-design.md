# Diseño: Precisión de matching TMDB y aislamiento de caché de streams

**Fecha:** 2026-12-29
**Alcance:** Backend / Web (`liss-tv` — aplica automáticamente también a `/api/v1/*` consumido por `lisstv_smarttv`).
**Tamaño:** Cambio enfocado de arquitectura de resolución (módulos de matching, TMDB, `poseidonhd` y caché).
**Estado:** Pendiente de aprobación del usuario.

---

## 1. Intención y por qué

Al reproducir títulos desde el catálogo unificado de TMDB, en algunos casos se reproduce una película o serie distinta a la elegida, y el listado de *"Otras fuentes"* muestra títulos sin relación.

En la traza en vivo de **`La venganza` (`pelicula/tmdb--1620334`, 2026, título original `Zemsta`)** se identificó la cadena exacta de fallos:

1. **IDs de TMDB ignorados en `poseidonhd`:** `poseidonhd` devolvió 3 películas llamadas `"La venganza"` sin año (`399173`, `726897` y `1620334`, siendo la `#3` la correcta). Aunque `poseidonhd` recibe `item.TMDbId`, no lo guardaba en `context.tmdbId`, y `classifyProviderMatch` tampoco rechaza candidatos con `tmdbId`/`imdbId` distinto al objetivo.
2. **Hueco de año ausente (`year === null`):** `classifyProviderMatch` promovía a `confidence: "high"` (`title_year`, score `1`) cualquier coincidencia exacta de título cuando `candidate.year` venía vacío. El primer empate (`ph-399173--la-venganza`) ganó el auto-play y quedó cacheado 24 h en `tmdb_source_matches`.
3. **Falsos positivos en *"Otras fuentes"*:** `scoreTitleMatch` devolvía `0.85` automático por contención de subcadena (`"la venganza"` dentro de *"Bambi: La venganza"*, *"Sisu: Camino a la venganza"* o *"La venganza del Charro Negro"*).
4. **Títulos en inglés omitidos:** `gnula` sí tenía la película correcta bajo su título en inglés (`Revenge`, 2026), pero solo se consultaban `title` (`es-MX`) y `originalTitle` (`Zemsta`).
5. **Riesgo de colisión de caché de streams:** `CachedDriverDecorator.getUrl` llamaba `resolveCachedStream(path)` sin `providerId`, y `normalizeMoviePath` recortaba `#sN-eM`, pudiendo cruzar streams entre proveedores con slugs sin prefijo (`gnula` / `pelis182`) o entre episodios distintos.

---

## 2. Objetivos, no-objetivos y anti-objetivos

### Objetivos
- **Cero auto-play de títulos equivocados por empate de nombre o falta de año:** ninguna fuente entra como `high` sin coincidencia de ID (`tmdbId`/`imdbId`) o coincidencia exacta de título + año confirmado (`<= 1` año de diferencia).
- **Rechazo inmediato por ID contradictorio:** si un proveedor expone `tmdbId` o `imdbId` distinto al de TMDB, se descarta inmediatamente.
- **Verificación bajo demanda vía `getDetail`:** cuando un proveedor sin año en cards de búsqueda (`seriesflix`, `lacartoons`, etc.) devuelve un título exacto, confirmar su año real en `getDetail` antes de aprobarlo como `high` o descartarlo.
- **Mejor cobertura en proveedores con títulos en inglés:** obtener el título en inglés desde TMDB en la misma petición de detalle (`append_to_response`, 0 requests extra).
- ***"Otras fuentes"* limpio:** eliminar el score ciego `0.85` por contención parcial para no listar películas ajenas.
- **Caché seguro y purga inmediata:** versionar las claves de `tmdb_source_matches` para invalidar automáticamente emparejamientos viejos erróneos, y aislar el caché de streams por `providerId` y coordenadas de episodio.

### No-objetivos
- No inspeccionar la duración real del manifest HLS (`#EXTINF`) en esta fase (queda como mejora futura si aparecen videos señuelo donde título y año sí coinciden).
- No cambiar el diseño visual de la web ni de `lisstv_smarttv`.
- No agregar nuevos proveedores ni dependencias npm.

### Anti-objetivos
- Auto-reproducir un título sin ID ni año verificado.
- Degradar el rendimiento de navegación/catálogo (la verificación por `getDetail` solo corre al resolver fuentes de un título concreto, con timeout acotado y respaldada por el caché SQLite de 7 días).
- Romper compatibilidad con enlaces legacy o pruebas existentes.

---

## 3. Restricciones

- **`AGENTS.md`:** TypeScript `strict` (sin `any`, sin `@ts-ignore`), patrón Strategy intacto (lógica específica de `poseidonhd` dentro de `strategies/poseidonhd/`), errores tipados, pruebas unitarias con mocks (sin llamadas de red reales en `npm test`).
- **Contratos de estrategia:** no se modifican las interfaces de `strategies/types.ts` ni `types/movie.ts` (se usa `MediaItem.context` ya existente).
- **Rendimiento:** la verificación `getDetail` solo se ejecuta para el candidato exacto sin año de cada proveedor (máximo 1 `getDetail` por proveedor sin año, en paralelo, con timeout corto).

---

## 4. Enfoques considerados

| Enfoque | Descripción | Trade-offs | Decisión |
| --- | --- | --- | --- |
| **A. Matching estricto rápido** | Exponer `tmdbId` en `poseidonhd`, rechazar `id_mismatch`, prohibir `high` sin año, endurecer `scoreTitleMatch` y aislar caché. | Cero latencia extra, pero proveedores sin año en cards (`seriesflix`, `lacartoons`) pierden auto-play y quedan siempre en manual. | Descartado |
| **B. Matching estricto + `getDetail` + títulos en inglés TMDB** | Todo lo de A, más título en inglés desde TMDB (0 requests extra) y verificación paralela con `getDetail` para candidatos exactos sin año. | ~300–800 ms extra solo la primera vez que se resuelve un título en proveedores sin año en búsqueda (luego cacheado 24 h); mantiene auto-play confiable y recupera fuentes válidas como `gnula`. | **Elegido** |
| **C. Enfoque B + probing de duración HLS** | Además de B, validar duración del `.m3u8` contra `runtime` de TMDB al arrancar el video. | Mayor complejidad y latencia en cada reproducción; riesgo de falsos rechazos en episodios o cortes distintos. | Diferido |

---

## 5. Diseño técnico

### 5.1 Exponer `tmdbId` y `originalTitle` en `poseidonhd`
- Archivo: `strategies/poseidonhd/get-all.operation.ts`.
- En `mapListItem`, poblar `context`:
  - `provider: POSEIDONHD_PROVIDER_ID`
  - `tmdbId: item.TMDbId` (cuando esté definido)
  - `originalTitle: item.titles?.original?.name?.trim()` (cuando esté definido y sea distinto de `title`)
- Esto permite que `classifyProviderMatch` identifique al instante `ph-1620334--la-venganza` como `high` (`tmdb_id`) y rechace `ph-399173--la-venganza` y `ph-726897--la-venganza` como `rejected` (`id_mismatch`).

### 5.2 Títulos en inglés desde TMDB sin requests extra
- Archivo: `services/tmdb.service.ts`.
- En `getTmdbDetail`:
  - Solicitar `append_to_response: "external_ids,translations"` (funciona igual en `/movie/{id}` y `/tv/{id}`).
  - Extraer el título en inglés (`iso_639_1 === "en"`, priorizando `iso_3166_1 === "US"` sobre otras variantes `"en"`, leyendo `data.title` en películas o `data.name` en series).
  - Construir `alternativeTitles: string[]` deduplicado (excluyendo los ya iguales a `title` y `originalTitle`) y exponerlo en `detail.context.alternativeTitles`.
- En `services/tmdb-source-resolver.service.ts`:
  - `buildSearchQueries` incluye `title`, `originalTitle` y hasta 1 título alternativo en inglés (`alternativeTitles[0]`), manteniendo el prefijo antes de `:` solo si difiere de los anteriores y tiene longitud `>= 3`.
  - Pasar `alternativeTitles` a `findAlternateProviders` y `classifyProviderMatch` para que `Revenge (2026)` en `gnula` coincida exactamente con `La venganza / Zemsta (2026)`.

### 5.3 Clasificación estricta y ranking (`services/cross-provider.service.ts`)
- Extender `MatchReason` con `"id_mismatch"` y `"title_unverified"`.
- Reglas de `classifyProviderMatch(target, candidate)`:
  1. **Tipo:** si `target.type && candidate.type && target.type !== candidate.type` → `rejected` (`type_mismatch`).
  2. **IDs externos (prioridad máxima y rechazo explícito):**
     - Comparar `imdbId` (`target.imdbId` vs `candidate.context?.imdbId ?? candidate.context?.imdb_id`): si ambos existen y coinciden → `high` (`imdb_id`, score `1`); si ambos existen y **difieren** → `rejected` (`id_mismatch`, score `0`).
     - Comparar `tmdbId` (`target.tmdbId` vs `candidate.context?.tmdbId ?? candidate.context?.tmdb_id`): si ambos existen y coinciden → `high` (`tmdb_id`, score `1`); si ambos existen y **difieren** → `rejected` (`id_mismatch`, score `0`).
  3. **Año explícito contradictorio:** si `targetYear` y `candidateYear` existen y `Math.abs(targetYear - candidateYear) >= 2` → `rejected` (`year_mismatch`, score `0`).
  4. **Comparación de títulos** contra `[target.title, target.originalTitle, ...(target.alternativeTitles ?? [])]` y también contra `candidate.context?.originalTitle` si el proveedor lo aporta:
     - **Coincidencia exacta normalizada (`exactMatch`):**
       - Si `targetYear === undefined` o (`candidateYear !== undefined && Math.abs(targetYear - candidateYear) <= 1`) → `high` (`title_year`, score `1`).
       - Si `targetYear !== undefined && candidateYear === undefined` → **`medium` (`title_unverified`, score `0.9`)** (nunca `high` directo).
     - **Coincidencia aproximada:** si `bestScore >= 0.72` → `medium` (`fuzzy`, score `bestScore`).
     - En otro caso → `rejected` (`low_score`, score `bestScore`).
- **Ranking explícito (desempate entre matches del mismo proveedor):**
  - `imdb_id` / `tmdb_id` (prioridad 3) > `title_year` (prioridad 2) > `title_unverified` (prioridad 1) > `fuzzy` (prioridad 0), y luego por `score`.
  - Aplicar la misma función de comparación tanto en `findAlternateProviders` como en `mergeMatchMaps` (`tmdb-source-resolver.service.ts`).

### 5.4 Endurecimiento de `scoreTitleMatch`
- Eliminar el retorno plano `0.85` de `hasWordBoundaryContainment`.
- Calcular similitud simétrica por tokens (filtrando tokens vacíos):
  - `jaccard = overlap / union`
  - `precision = overlap / candidateTokens.size`
  - `recall = overlap / queryTokens.size`
  - `f1 = (2 * precision * recall) / (precision + recall)`
  - Si hay contención de frontera de palabra **y** `Math.min(queryTokens.size, candidateTokens.size) / Math.max(queryTokens.size, candidateTokens.size) >= 0.7`, permitir piso de `0.8` (cubre prefijos menores sin aceptar *"Bambi: La venganza"* para *"La venganza"*).
  - En otro caso usar `Math.max(jaccard, f1 * 0.9)` con umbral mínimo `0.72`.

### 5.5 Verificación bajo demanda con `getDetail` (`services/tmdb-source-resolver.service.ts`)
- Después de ejecutar `findAlternateProviders` para las queries del título:
  - Identificar los proveedores cuyo mejor match actual sea `confidence === "medium"` con `matchReason === "title_unverified"` (título exacto, pero sin año ni ID en las tarjetas de búsqueda).
  - Consultar `driver.getDetail(match.link)` en paralelo para esos candidatos (con timeout individual de `4_000 ms`, aprovechando `CachedDriverDecorator.getDetail` que ya cachea 7 días).
  - Re-evaluar `classifyProviderMatch` combinando la metadata del detalle (`detail.year`, `detail.context`, `detail.title`):
    - Si pasa a `high` → promover a `high`, actualizar `year` y `context` con los datos del detalle.
    - Si pasa a `rejected` (`year_mismatch` o `id_mismatch`) → eliminar del mapa de fuentes.
    - Si `getDetail` falla, vence timeout o sigue sin año → dejar en `medium` (`title_unverified`) para selección manual en *"Otras fuentes"*.

### 5.6 Versionado de caché TMDB y aislamiento de caché de streams
- **Invalidación limpia de `tmdb_source_matches`** (`services/tmdb-source-cache.store.ts` / `services/tmdb-source-resolver.service.ts`):
  - Versionar la clave canónica a `v2:${type}:${tmdbId}` (constante `TMDB_SOURCE_CACHE_VERSION = "v2"`), descartando automáticamente cualquier match viejo envenenado en `data/movies.db` sin requerir migración manual en prod.
- **Aislamiento del caché de streams por proveedor y episodio:**
  - `services/minio.service.ts` (`normalizeMoviePath`): conservar coordenadas de episodio `#s(\d+)-e(\d+)` antes de recortar el hash, convirtiéndolo en sufijo `/s$1-e$2` cuando esté presente.
  - `drivers/cached-driver.decorator.ts` (`getUrl`): construir la ruta efectiva de caché con temporada/episodio si vienen en `options` y no en `path`, y pasar siempre `this.id` a `resolveCachedStream(cachePath, this.id)`.
  - `services/stream-cache.service.ts` (`resolveCachedStream`, `persistManifestContent`, `persistUpstreamManifest`, `persistStreamUrl`):
    - Cuando `providerId` está definido, consultar únicamente `get(providerId, ...)` (nunca `getAny` cross-provider).
    - Usar una clave de MinIO simétrica prefijada por proveedor (`${providerId}/${cleanPath}`) tanto al guardar como al leer cuando `providerId` está presente, evitando que rutas genéricas sin prefijo (`/pelicula/<slug>` de `gnula` vs `pelis182`) colisionen en MinIO. Si hay un miss sobre objetos viejos sin prefijo, se re-resuelve una sola vez y queda guardado bajo la clave aislada.

---

## 6. Decisiones propuestas (marcadas para tu revisión)
- Usar `append_to_response=external_ids,translations` en TMDB (en vez de `alternative_titles`, ya que `translations` funciona idéntico en películas y series y trae directamente `en-US`).
- Timeout de verificación `getDetail` de `4_000 ms` por proveedor sin año (solo se dispara para matches exactos sin año).
- Versionar las claves de `tmdb_source_matches` como `v2:<type>:<tmdbId>` para purgar automáticamente entradas viejas erróneas al desplegar.
- No incluir verificación de duración del `.m3u8` en esta iteración (mantenerla fuera de alcance salvo que luego aparezcan videos señuelo con título+año idénticos).

---

## 7. Qué queda para la implementación y pruebas
- Actualizar los módulos indicados manteniendo el patrón Strategy y TypeScript estricto.
- Añadir pruebas unitarias con mocks cubriendo:
  1. Caso real `La venganza` (`tmdbId: 1620334`, 2026): rechaza `ph-399173` y `ph-726897` (`id_mismatch`), elige `ph-1620334` (`tmdb_id`), encuentra `Revenge (2026)` en `gnula` vía título en inglés, y rechaza *"Bambi: La venganza"*, *"Sisu: Camino a la venganza"* y *"La venganza del Charro Negro"*.
  2. Candidato sin año en búsqueda: queda en `title_unverified` (`medium`) y se promueve a `high` o se rechaza tras verificación por `getDetail`.
  3. Desempate de prioridad: `tmdb_id`/`imdb_id` siempre vence a `title_year`.
  4. Aislamiento de caché de streams entre proveedores con mismo `/pelicula/<slug>` y entre episodios `#s1-e1` vs `#s1-e2`.
- Ejecutar `npx tsc --noEmit`, `npm test` y linter antes de cerrar.
