# Diseño: Búsqueda y cambio de proveedor durante la reproducción (Web + API v1 Smart TV)

**Fecha:** 2026-12-11  
**Tamaño:** Proyecto  
**Alcance:** `services/cross-provider.service.ts`, `services/v1-catalog.service.ts`, `app/api/v1/alternatives/route.ts`, `app/actions/movie.ts`, `components/PlayerView.tsx`, `components/ui/AlternateProvidersPanel.tsx` (nuevo), `utils/api-v1.ts`, y tests unitarios.

## Intención y por qué

Cuando un usuario intenta ver una película o un episodio de una serie y el proveedor actual falla (o el stream va lento/inestable), hoy solo puede volver atrás, cambiar el proveedor global manualmente, buscar el título de nuevo y navegar hasta el episodio. Queremos que pueda ver en el mismo reproductor qué otros proveedores habilitados tienen ese título y cambiar la URL de reproducción al vuelo, tanto en la **app web (Mobile/Desktop/Smart TV)** como en la **API `/api/v1` para Smart TV**.

## Objetivos

- Buscar un título en paralelo en todos los proveedores habilitados (excluyendo el proveedor actual y los deshabilitados como `solo-latino` y `cinecalidad`, y respetando capacidades como `serieslan` solo series) con timeout acotado por proveedor (`5_000 ms`).
- Emparejar coincidencias por título normalizado (sin acentos, signos ni año entre paréntesis) y filtrar por tipo (`pelicula` vs `serie`) cuando esté disponible.
- Exponer la misma lógica compartida (`services/cross-provider.service.ts`) a:
  1. **Web (`PlayerView.tsx` vía Server Actions):** botón **"Proveedores"** en la barra superior del reproductor (compatible con navegación espacial de Smart TV) y búsqueda automática en la pantalla de error de `PlayerView`.
  2. **API v1 Smart TV:** nuevo endpoint autenticado `GET /api/v1/alternatives` y soporte transparente en `POST /api/v1/stream` para resolver el episodio exacto (`season`/`episode`) en proveedores cuyo `getUrl` requiere el `episode.link` obtenido desde `getDetail`.
- Al cambiar de proveedor durante la reproducción, preservar el `currentTime` actual del reproductor para continuar en el mismo punto sin recargar la página ni cambiar el proveedor global del usuario.

## No objetivos / Anti-objetivos

- **No objetivo:** Cambiar la cookie global `liss_provider` al seleccionar un proveedor alternativo en el reproductor (el cambio aplica solo a la reproducción actual).
- **No objetivo:** Pre-resolver URLs HLS (`getUrl`) de todos los proveedores candidatos en paralelo antes de que el usuario elija uno (evita sobrecarga y rate-limits).
- **No objetivo:** Modificar estrategias concretas de proveedores (`strategies/<provider>/...`); todo consumo pasa por `DriverRegistry` y la interfaz `MovieDriver`.
- **Anti-objetivo:** Bloquear la respuesta completa porque un proveedor externo esté caído o lento (si uno falla o agota sus `5s`, se omite y se devuelven los demás).

## Restricciones

- Arquitectura Strategy / SOLID de `AGENTS.md`: la UI y los servicios cross-provider nunca importan proveedores concretos; solo usan `DriverRegistry` y `MovieDriver`.
- Reutilizar el mapa de capacidades/habilitación de proveedores (`PROVIDER_CAPABILITIES` en `services/v1-catalog.service.ts`) como fuente única de verdad para saber qué proveedores están habilitados y si soportan películas o series.
- Autenticación de `/api/v1/alternatives` mediante `requireV1Auth(req)` con el mismo formato de error `V1ErrorPayload`.
- TypeScript `strict` sin `any` ni `@ts-ignore`; pruebas unitarias con drivers mockeados.

## Enfoques considerados

1. **Enfoque 1 — Búsqueda rápida en catálogo + resolución de episodio/URL al elegir (Elegido):** Busca en paralelo por título (`driver.getAll({ search })`) con timeout de `5s` por proveedor y devuelve los candidatos ordenados por relevancia. Al elegir uno, el servidor resuelve `getDetail` (si es serie y el proveedor requiere `episode.link`) y `getUrl`. Rápido (~1–2s) y bajo tráfico contra upstreams.
2. **Enfoque 2 — Búsqueda + verificación de episodio (`getDetail`) antes de listar:** Confirma que `SxE` existe en cada proveedor antes de mostrar la lista, pero multiplica el scraping y añade 3–6s de espera antes de ver opciones. Descartado para mantener respuesta rápida.
3. **Enfoque 3 — Pre-resolución paralela de `getUrl`:** Riesgo alto de rate-limit y latencia excesiva. Descartado.

## Decisiones de diseño

### 1. Servicio compartido `services/cross-provider.service.ts`

- **`findAlternateProviders(params)`**:
  - Parámetros: `{ title: string; type?: "movie" | "pelicula" | "serie" | "anime"; excludeProvider?: string; season?: number | string; episode?: number | string; perProviderTimeoutMs?: number }`. *(Decisión del diseño: aceptar tanto `"movie"` como `"pelicula"` para compatibilidad directa con `V1MediaDetail.type`; `"anime"` filtra a `supportsSeries` si hay `season`/`episode`, o permite ambos si no.)*
  - Limpia el título de búsqueda (remueve sufijos tipo `(2020)`, `Temporada X`, `S01E02`, espacios extra) y normaliza para scoring (`NFD` sin diacríticos, minúsculas, alfanumérico).
  - Obtiene los proveedores habilitados desde las capacidades compartidas, filtrando `excludeProvider` y verificando `supportsMovies` / `supportsSeries` según `type` (si hay `season` o `episode`, infiere `type = "serie"`).
  - Ejecuta `driver.getAll({ search: queryTitle, pageNumber: 1 })` en paralelo con `Promise.allSettled` y timeout individual de `5_000 ms`.
  - De cada proveedor que responda, elige el mejor match cuyo título normalizado cumpla un umbral de coincidencia razonable (coincidencia exacta, contención o intersección de tokens >= 0.6) y descarta falsos positivos obvios.
  - Devuelve `{ query: string; alternatives: AlternateProviderMatch[] }` donde cada `AlternateProviderMatch` incluye:
    - `provider`: string (id del proveedor)
    - `providerName`: string (nombre legible)
    - `title`: string
    - `link`: string
    - `image`: string | null
    - `year`: string | null
    - `type`: `MediaType | null`
    - `context`: `Record<string, unknown> | null`
    - `score`: number (para ordenar mejores coincidencias primero)

- **`resolveAlternateStream(params)`**:
  - Parámetros: `{ provider: string; link: string; season?: number | string; episode?: number | string; detailContext?: Record<string, unknown>; language?: string }`.
  - Obtiene `driver = DriverRegistry.resolveDriverForContent(provider)`.
  - Si `season` y `episode` están presentes:
    - Obtiene `detail = await driver.getDetail(link)` (ya cacheado por `CachedDriverDecorator`) y busca el episodio que coincida con `(season, episode)` dentro de `detail.episodes`.
    - Si encuentra el episodio, usa `episode.link` y fusiona `episode.context` con `detailContext` (garantizando que funcione en **todos** los proveedores, incluyendo `serieslan`, `seriesmetro`, `gnula`, `pelis182`, `pelismart`, `megadede`).
    - Si `detail.episodes` no contiene ese `(season, episode)`, lanza un error claro (`Episodio SxE no disponible en <providerName>`).
  - Llama a `driver.getUrl(targetLink, options)` y devuelve el `Url` resuelto.

### 2. API v1 para Smart TV

- **Nuevo endpoint `GET /api/v1/alternatives`** (`app/api/v1/alternatives/route.ts`):
  - Protegido con `requireV1Auth(req)`.
  - Query params:
    - `title` (obligatorio, string no vacío)
    - `type` (opcional: `"movie"` | `"pelicula"` | `"serie"` | `"anime"`)
    - `excludeProvider` (opcional)
    - `season` y `episode` (opcionales, para inferir serie si `type` no viene)
  - Responde `200` con `{ query: string; alternatives: V1AlternateProviderItem[] }` (tipado en `utils/api-v1.ts`).
- **Integración con `POST /api/v1/stream`**:
  - *(Decisión del diseño)* Acepta un flag booleano explícito y opcional `resolveEpisodeFromDetail?: boolean`. Cuando viene en `true` junto con `provider`, `link`, `season` y `episode`, `getStreamPayload` delega en `resolveAlternateStream` para localizar el episodio exacto en `driver.getDetail(link)` antes de llamar a `driver.getUrl`. Así no se agregan heurísticas por proveedor ni se altera ningún caller existente de `POST /api/v1/stream`.
  - Si el episodio `(season, episode)` no existe en ese proveedor alternativo, `POST /api/v1/stream` responde `404` con `code: "NOT_FOUND"`.

### 3. UI en Web (`PlayerView.tsx` + `AlternateProvidersPanel.tsx`)

- **Server Actions en `app/actions/movie.ts`:**
  - `findAlternateProvidersAction(input)` → delega en `findAlternateProviders`.
  - `resolveAlternateStreamAction(input)` → delega en `resolveAlternateStream` (envuelto en el manejo estándar `{ error: string } | Url`).
- **En `PlayerView.tsx`:**
  - Barra superior junto al botón volver: botón **"Proveedores"** con `FocusElementProvider` (navegable por control remoto en Smart TV y click/touch en Desktop/Mobile).
  - Al abrir el panel, carga (y cachea en estado local para el `link` actual) la lista de proveedores alternativos.
  - En la **pantalla de error** (`errorMessage` o `!primaryUrl` al fallar `getMovieUrl`): dispara automáticamente `findAlternateProvidersAction` y muestra la lista de proveedores alternativos directamente debajo del mensaje de error, con botón para probar cualquiera sin salir del player. *(Decisión del diseño: los errores en mitad de reproducción dentro de `VideoPlayer` no disparan búsqueda automática en esta iteración porque el botón **"Proveedores"** ya está disponible en la barra superior.)*
  - Al seleccionar un proveedor alternativo:
    - Captura `player.current?.currentTime` antes de cambiar.
    - Muestra estado de carga en el botón/panel mientras resuelve `resolveAlternateStreamAction`.
    - Si resuelve con éxito, actualiza `movieUrl` y `startTime` localmente y muestra un indicador discreto del proveedor activo. *(Decisión del diseño: `moviePreview`, `continueWatching` en PocketBase y `NextEpisode` se mantienen ligados al ítem original para no duplicar registros ni re-disparar el `useEffect` de carga inicial.)*
    - Si ese proveedor falla (p. ej. no tiene ese episodio), muestra el error inline en ese ítem y permite elegir otro proveedor de la lista sin perder la reproducción actual.

## Lo que queda para la implementación

- Detalles exactos de normalización/scoring de títulos y parsing de números de temporada/episodio en `detail.episodes` (p. ej. `"Temporada 5"` vs `"5"`, `"5x02"` vs `"2"`).
- Estilizado responsive del panel (`AlternateProvidersPanel`) para Desktop, Mobile y Smart TV (`FocusContextProvider`).
- Tests unitarios para `cross-provider.service.ts`, `GET /api/v1/alternatives`, y resolución de episodio en `POST /api/v1/stream`.
