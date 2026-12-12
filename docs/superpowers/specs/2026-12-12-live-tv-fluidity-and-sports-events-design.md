# Diseño: Fluidez de TV en Vivo y Eventos Deportivos On-Demand (Sin Iframes)

**Fecha:** 2026-12-12
**Estado:** Aprobado
**Alcance:** Proyecto completo en 2 fases (Fase 1: Fluidez 24/7 · Fase 2: Deportes en vivo dinámicos)

---

## 1. Intención y Por Qué

`liss-tv` ya cuenta con un catálogo de TV en vivo alimentado por `npm run live:maintain` (ejecutado cada domingo en Dokploy) a partir de listas M3U públicas definidas en `config/live-catalog.default.json`. Sin embargo, en el uso real (2–3 usuarios habituales, máximo 5–6 simultáneos en entorno personal/familiar) se presentan dos problemas principales:

1. **Canales 24/7 trabados o caídos:** El prober actual (`lib/live-tv/prober.ts`) solo verifica 16 KB del primer segmento con hasta 6 s de latencia sin medir velocidad sostenida, y el ranker (`lib/live-tv/catalog/ranker.ts`) prioriza resolución (1080p) por encima de estabilidad/velocidad. Además, el cron semanal deja enlaces muertos o saturados durante días (en el último reporte solo sobrevivieron 44 de 153 canales con 56 señales totales, casi sin respaldos). En reproducción, cada usuario abre una conexión independiente al origen y el reproductor solo hace failover tras un error fatal, nunca cuando un stream se queda trabado en *buffering*.
2. **Colapso en partidos importantes de fútbol:** Las listas M3U públicas de GitHub/GitLab son enlaces compartidos que se saturan inevitablemente durante partidos grandes (Champions, LaLiga, Liga MX, etc.). Plataformas como `lacancha.tv` funcionan bien porque resuelven streams frescos y dinámicos por evento al momento del partido.

El objetivo es lograr una experiencia fluida en canales 24/7 y ver partidos importantes sin cortes, **sin pagar listas IPTV privadas** y **sin usar iframes** (reproducción 100% nativa en `LiveVideoPlayer` para Web, Móvil y Android TV).

---

## 2. Metas, No-Metas y Anti-Metas

### Metas
- **Fase 1 (Fluidez 24/7):**
  - Detectar velocidad sostenida y salud real de cada candidato en `prober.ts` y priorizar fluidez sobre resolución bruta en `ranker.ts`.
  - Aumentar la frescura del catálogo M3U (cron cada 6–12 h, uso de `GITHUB_TOKEN`, limpieza de fuentes rotas) y maximizar señales de respaldo de hosts distintos.
  - Compartir conexiones upstream entre los 2–6 usuarios simultáneos mediante caché corta en memoria + *request coalescing* en `stream-handler.ts`.
  - Cambiar automáticamente a Señal 2/3 en el cliente cuando un canal sufre *rebuffering* crónico (no solo ante error fatal).
- **Fase 2 (Eventos Deportivos On-Demand):**
  - Introducir una capa desacoplada por patrón Strategy para proveedores de eventos deportivos web (empezando por `lacancha.tv`, extensible a otros sitios) que extraiga en el servidor la URL real reproducible (`.m3u8` / `.ts`) + headers (`Referer`/`Origin`) usando HTTP o `playwright`.
  - Exponer los partidos en un grupo destacado **"Eventos en Vivo"** al inicio de TV en Vivo **y** usar esas mismas fuentes como señales de respaldo dinámicas para canales deportivos 24/7 (ESPN, FOX Sports, TUDN, Sky Sports LaLiga, DAZN, M+ LaLiga, etc.).
  - Reproducir todo de forma nativa en `LiveVideoPlayer` (HLS/MPEG-TS) a través del mismo proxy con tokens firmados (`/api/live/stream` y `/api/v1/live/*`).

### No-Metas
- Integrar suscripciones IPTV de pago (Xtream Codes privados, listas de pago).
- Mostrar reproductores embebidos en `<iframe>` o redirigir al usuario a webs externas con anuncios.
- Construir un transcodificador permanente de video completo (FFmpeg solo se mantiene para el remux de audio MPEG-TS ya existente).
- Soportar reproducción de streams protegidos con DRM (Widevine/PlayReady/ClearKey); si una señal extraída requiere DRM, se descarta y se prueba otra señal/proveedor.
- Levantar contenedores Docker nuevos en Dokploy en esta iteración (no usar `flaresolverr` ni `warp`, que ya están obsoletos en producción).

### Anti-Metas (qué haría fallar el proyecto aunque técnicamente compile)
- Que `playwright` agote la RAM/CPU del servidor de producción por abrir demasiados navegadores en paralelo o dejar páginas colgadas.
- Que el failover por *rebuffering* entre en bucle infinito saltando entre señales cada 2 segundos.
- Que la caída de un sitio deportivo (ej. cambio de dominio o bloqueo temporal de `lacancha.tv`) rompa o bloquee la carga del catálogo normal de TV en Vivo.
- Exponer URLs upstream o headers privados de proveedores al cliente.

---

## 3. Restricciones

- **Entorno de producción (Dokploy):** VPS/servidor con **8 GB de RAM**, Next.js App Router + Node.js con `playwright` activo en el contenedor. `flaresolverr` y `warp` están obsoletos y **no** deben usarse ni asumirse disponibles.
- **Uso esperado:** 2–3 usuarios simultáneos normalmente, 5–6 máximo.
- **Mismo egreso IP (decisión de diseño):** Tanto `browser-pool.ts` como `stream-handler.ts` salen por conexión directa desde el mismo contenedor/IP para mantener compatibilidad con tokens `.m3u8` vinculados a IP (IP-bound). Al iniciar la Fase 2 se verificará la accesibilidad directa de `lacancha.tv` desde ese entorno.
- **Clientes soportados:** Web (desktop y móvil) + app Android/TV vía Capacitor y endpoints `/api/v1/live/*`. Todo debe funcionar sin iframes y sin romper el contrato público de `PublicLiveChannel`.
- **Arquitectura (`AGENTS.md`):**
  - Patrón Strategy + SOLID (contratos primero, un proveedor = una carpeta, sin `if/switch` por proveedor fuera del registro, errores de dominio tipados).
  - TypeScript en modo `strict`, prohibido `any`.
  - Pruebas unitarias con respuestas de red/proveedores **mockeadas** (sin llamadas reales en tests).

---

## 4. Enfoques Considerados

Se evaluaron tres alternativas antes de elegir la arquitectura:

| Enfoque | Descripción | Trade-offs |
| --- | --- | --- |
| **A. Solo optimización M3U** | Mejorar prober, ranker, cron frecuente, proxy con caché compartida y failover por trabado, sin añadir fuentes nuevas. | Cero complejidad extra y bajo mantenimiento, pero **no resuelve los partidos grandes de fútbol**: las URLs M3U públicas colapsan en el origen en hora pico aunque tu servidor abra 1 sola conexión. |
| **B. Optimización M3U + Extractores dinámicos deportivos (Elegido)** | Todo lo del Enfoque A para 24/7 + estrategias server-side que extraen `.m3u8` + headers de sitios deportivos web (ej. `lacancha.tv`) con HTTP/`playwright` y los sirven por el proxy nativo sin iframes. | Cubre fútbol latino (ESPN, TUDN, FOX, Liga MX) y europeo (LaLiga, Champions) dentro del stack actual sin contenedores nuevos. Requiere mantenimiento ocasional de extractores si los sitios cambian de HTML/dominio, mitigado por el patrón Strategy. |
| **C. Optimización M3U + AceStream P2P (sidecar Docker)** | Enfoque A + contenedor `acestream-engine` en Dokploy consumido por HTTP en `stream-handler.ts`. | Excelente estabilidad P2P en Champions/LaLiga, pero exige un contenedor extra (~200–300 MB RAM), 5–10 s de arranque y tiene muy poca cobertura de fútbol latino (TUDN, ESPN Latino, Liga MX). |

**Por qué se eligió el Enfoque B:** Ataca ambos problemas (canales 24/7 y partidos grandes latinos + europeos) sin iframes ni contenedores nuevos, reutilizando `playwright` y el patrón Strategy ya probado en `liss-tv`. Además, al diseñar la capa deportiva con estrategias desacopladas, el Enfoque C (AceStream) puede enchufarse a futuro como una estrategia adicional sin reescribir la UI ni el proxy.

---

## 5. Diseño Detallado

### Fase 1: Fluidez y Resiliencia en Canales 24/7

#### 1.1 Prober de Velocidad Sostenida y Salud Real (`lib/live-tv/prober.ts`)
- **Problema actual:** `verifySegmentReachable` solo pide `bytes=0-16383` (16 KB) y aprueba hasta 6 000 ms de latencia total. Un servidor saturado entrega los primeros 16 KB y luego se ahoga al reproducir video real.
- **Cambio:**
  - Mantener la validación de manifiesto, codecs incompatibles y H.264 entrelazado.
  - Extender la verificación de segmento para descargar una muestra real (ej. 256 KB–512 KB o el primer segmento completo con tope de 1 MB y timeout acotado) midiendo el tiempo de transferencia para calcular `throughputKbps` y `segmentDownloadMs`.
  - Rechazar candidatos cuya velocidad sostenida esté por debajo de un umbral mínimo configurable (propuesta del diseñador: `minThroughputKbps` por defecto ~800 kbps para SD/desconocido y ~1 800 kbps para HD, o bien penalizarlos fuertemente si no alcanzan el bitrate declarado del stream).
  - En `ChannelProbeResult` (`lib/live-tv/types.ts`), agregar campos opcionales `throughputKbps?: number` y `segmentDownloadMs?: number` (compatibles hacia atrás).

#### 1.2 Ranking Orientado a Fluidez (`lib/live-tv/catalog/ranker.ts`)
- **Problema actual:** Ordena estrictamente `qualityTier` (1080p > 720p > SD) antes que latencia/velocidad.
- **Cambio:**
  - Introducir un puntaje compuesto donde **fluidez/estabilidad pesa más que resolución bruta**:
    1. Streams HLS estables y rápidos (buen `throughputKbps` y baja latencia) superan a streams 1080p lentos o cercanos al timeout.
    2. Entre streams igual de rápidos/estables, se prefiere 1080p > 720p > SD y HLS > MPEG-TS.
  - Mantener la regla de **diversidad de hosts** en `selectTopCandidates` (no llenar los 3 respaldos con URLs del mismo servidor) y evaluar subir `DEFAULT_MAX_SOURCES_PER_CHANNEL` a 3–4 para canales de Deportes.

#### 1.3 Frescura y Fuentes del Catálogo (`config/live-catalog.default.json` y Dokploy)
- Limpiar URLs curadas rotas o que devuelven 404 (como las entradas obsoletas que generaban warnings en el reporte).
- Configurar el cron en Dokploy para ejecutar `npm run live:maintain` cada **6–12 horas** (en lugar de solo domingos) y documentar la variable `GITHUB_TOKEN` en Dokploy para evitar el rate-limit HTTP 403 observado en `data/live-maintenance-report.json`.
- Opcionalmente permitir un modo rápido `--clean-only` más frecuente si se desea podar canales muertos en menos de 1 minuto entre corridas completas.

#### 1.4 Caché Compartida y Request Coalescing en el Proxy (`lib/live-tv/stream-handler.ts`)
- **Objetivo:** Que cuando 2–6 usuarios vean el mismo canal o partido simultáneamente, el servidor solo abra **1 conexión upstream** por manifiesto/segmento.
- **Diseño:**
  - Crear un módulo dedicado `lib/live-tv/stream-cache.ts` (SRP, testeable de forma aislada) con:
    - **In-flight deduplication (request coalescing):** Un `Map<cacheKey, Promise<CachedUpstreamResponse>>` que agrupa peticiones concurrentes a la misma URL+headers para que solo una salga a internet y las demás reciban el mismo resultado.
    - **Caché LRU acotada en memoria:**
      - Manifiestos HLS (`.m3u8`): TTL corto (~1.5–2 s) para respetar ventanas en vivo sin desfasar el directo.
      - Segmentos media (`.ts` / `.m4s`): TTL ~10–15 s (suficiente para que los 2–6 clientes ligeramente desfasados reutilicen el mismo segmento).
      - Límite estricto de memoria total (decisión de diseño, dimensionada para 8 GB de RAM: tope de **96 MB**, descartando entradas antiguas por LRU y sin cachear streams MPEG-TS continuos infinitos ni respuestas de error).
  - La respuesta cacheada se reescribe con tokens válidos por solicitud (o reutilizando el manifiesto reescrito mientras el token siga vigente, ya que el token tiene TTL mucho mayor a 2 s).

#### 1.5 Failover Inteligente por Trabado (`LiveHlsPlayer.tsx`, `LiveMpegTsPlayer.tsx`, `LiveVideoPlayer.tsx`)
- **Problema actual:** `LiveVideoPlayer` solo salta a `Señal 2` cuando `hls.js` emite un error fatal tras agotarse 4 reintentos. Un stream lento que se traba 5 s cada 10 s nunca dispara failover.
- **Cambio:**
  - Agregar un monitor ligero de salud de reproducción en `LiveHlsPlayer` (y equivalente en `LiveMpegTsPlayer`):
    - **Stall prolongado:** Si `waiting`/buffering dura más de un umbral continuo (propuesta: ~10–12 s) una vez iniciada la carga o durante reproducción, notificar degradación (`onStallFailover`).
    - **Rebuffering crónico:** Si ocurren >= 3 episodios de buffering dentro de una ventana móvil de 30 s, disparar cambio automático a la siguiente señal disponible.
  - En `LiveVideoPlayer`:
    - Mostrar brevemente un aviso sutil en el HUD/pill (ej. *"Señal lenta, cambiando a Señal 2..."*) al hacer failover automático.
    - Evitar bucles infinitos: registrar señales degradadas/fallidas con un *cooldown* (ej. 60 s) y, si todas las señales del canal se agotan, quedarse en la mejor disponible o mostrar estado de error con opción manual de reintentar/cambiar señal.

---

### Fase 2: Eventos Deportivos Dinámicos y Respaldos (Sin Iframes)

#### 2.1 Arquitectura Strategy de Deportes (`lib/live-tv/sports/`)
Siguiendo estrictamente `AGENTS.md`, cada proveedor deportivo vive en su propia carpeta y los consumidores dependen solo de interfaces:

```text
lib/live-tv/sports/
├── types.ts                  # Contratos: SportsEventProvider, LiveSportsEvent, ResolvedSportsStream, errores de dominio
├── registry.ts               # SportsProviderRegistry (orquestación, timeouts, aislamiento de fallos)
├── service.ts                # SportsLiveService (caché de agenda, resolución lazy de streams, mapeo a canales 24/7)
├── browser-pool.ts           # Pool acotado de Playwright (max 2 extracciones concurrentes, timeout estricto, cierre limpio)
├── channel-matcher.ts        # Empareja nombres de señales deportivas (ej. "ESPN 2", "TUDN") con IDs del catálogo 24/7
└── providers/
    └── lacancha/
        ├── get-events.ts     # Obtiene agenda de partidos del día y opciones/señales disponibles
        ├── get-stream.ts     # Resuelve la URL real (.m3u8/.ts) + headers (HTTP primero, fallback Playwright)
        ├── mapper.ts         # Transforma HTML/JSON de lacancha.tv al modelo de dominio
        └── index.ts          # Exporta el proveedor implementando SportsEventProvider
```

- **Contratos clave (`types.ts`):**
  - `SportsEventProvider`:
    - `readonly id: string`
    - `readonly name: string`
    - `getEvents(): Promise<LiveSportsEvent[]>` — obtiene partidos activos/próximos y sus opciones de señal (sin resolver todavía los `.m3u8` para mantener la carga rápida).
    - `resolveStream(sourceRef: SportsSourceRef): Promise<ResolvedSportsStream>` — extrae al vuelo `{ streamUrl, headers, format, expiresAt }` cuando el usuario selecciona el evento o cae en respaldo.
  - Errores tipados de dominio (`SportsProviderError`, `SportsStreamNotFoundError`, `SportsDrmUnsupportedError`).
- **Extracción sin iframes (`get-stream.ts` + `browser-pool.ts`):**
  1. **Intento rápido por HTTP/Cheerio** siempre que la página/embed exponga la URL del manifiesto o endpoint JSON directamente.
  2. **Fallback controlado con Playwright** (interceptando respuestas de red `.m3u8` / `application/vnd.apple.mpegurl` y capturando `Referer`, `Origin` y `User-Agent`), bloqueando recursos innecesarios (imágenes, fuentes, anuncios, trackers) para velocidad y bajo consumo de RAM.
  3. **Filtro anti-DRM:** Si el manifiesto o la página requiere Widevine/ClearKey (ej. `#EXT-X-KEY` con esquema DRM no estándar o `.mpd` cifrado), lanzar `SportsDrmUnsupportedError` para que el flujo pase automáticamente a la siguiente señal disponible.
  4. **Seguridad de recursos (decisión de diseño):** Semáforo compartido a nivel de proceso para `playwright` (máximo 2 extracciones deportivas concurrentes, coordinado con los scrapers VOD existentes para no provocar picos de RAM incluso con 8 GB disponibles), timeout duro de 15 s por extracción, y caché en memoria del stream resuelto (ej. 5–10 min o hasta `expiresAt`) con *request coalescing* para que si 5 usuarios abren el mismo partido a la vez, Playwright solo se ejecute **1 vez**.

#### 2.2 Integración con el Catálogo y la UI (Opción 1 Elegida)
- **Grupo `"Eventos en Vivo"` al inicio (solo partidos en curso o por empezar):**
  - `LiveCatalogService.getPublicCatalog()` consulta `SportsLiveService.getActiveEvents()` (cacheado en memoria 5 min, con *fail-open*: si falla o tarda demasiado, se devuelven los canales 24/7 sin bloquear).
  - **Ventana de visibilidad:** Solo se incluyen partidos **en juego** o que **empiezan en los próximos 20–30 minutos** (evitando listar partidos lejanos sin señal activa). Las horas de inicio se envían en ISO UTC y se formatean en la zona horaria local del cliente.
  - Cada partido se proyecta como un `PublicLiveChannel` con `group: "Eventos en Vivo"` y nombre claro (ej. `"Real Madrid vs Barcelona · 14:00"`), y sus opciones de transmisión como `sources[]` (`Señal 1`, `Señal 2`, ...).
  - En `LiveTvWorkspace.tsx` (decisión de diseño):
    - La categoría `"Eventos en Vivo"` se fija en **primera posición** cuando existan eventos disponibles.
    - El **auto-play inicial** al abrir `/en-vivo` selecciona el primer canal 24/7 (no un evento dinámico) para evitar lanzar Playwright automáticamente en cada visita.
    - Un **refresco periódico silencioso** cada ~5 minutos actualiza el catálogo en segundo plano para que partidos que estén por iniciar aparezcan sin recargar la página.
- **Respaldo automático y rescate en canales deportivos 24/7 (decisión de diseño):**
  - `channel-matcher.ts` vincula las señales deportivas disponibles (ej. `ESPN`, `TUDN`, `FOX Sports`, `Sky Sports LaLiga`, `DAZN LaLiga`, `M+ LaLiga`) contra el catálogo canónico de `config/live-catalog.default.json` (donde los canales españoles de LaLiga ya tienen `allowSpain: true`).
  - Si el canal 24/7 ya existe en `canales.m3u`, la señal dinámica se añade al final de `sources[]` como respaldo; si el canal deportivo murió y no está en `canales.m3u` pero sí tiene señal dinámica activa, `LiveCatalogService` lo sintetiza en el grupo `Deportes` con esa señal para que no desaparezca.
- **Resolución Lazy, Expiración de Tokens a Mitad de Partido y `/api/v1/live/stream` (decisión de diseño):**
  - Las `sources` dinámicas usan un `playbackUrl` apuntando al mismo endpoint `/api/live/stream?channelId=<dynamicSourceId>` (sin exponer la URL de origen al cliente).
  - En `/api/v1/live/stream` (Android/TV nativo), en lugar de resolver sincrónicamente o sellar la URL upstream por 6 horas, el endpoint devuelve un token firmado diferido que referencia `dynamicSourceId`, evitando timeouts en el arranque y permitiendo renovación transparente.
  - Cuando llega la petición al proxy (`stream-handler.ts`):
    1. Si el `channelId` o token pertenece a una fuente dinámica, invoca `SportsLiveService.resolveStream(dynamicSourceId)` (con coalescing + caché).
    2. `LiveTokenPayload` (y `manifest-rewriter.ts`) transporta un campo opcional `dynamicSourceId`. Si a mitad de un partido el origen devuelve `401`/`403`/`410` por expiración de token upstream, `stream-handler.ts` invalida la entrada cacheada de `dynamicSourceId`, re-resuelve la señal una vez de forma transparente y reintenta antes de reportar error al cliente.
    3. A partir de ahí, el manifiesto reescrito y todos los segmentos `.ts` fluyen idénticos a cualquier canal HLS nativo en Web, Móvil y Android TV.

---

## 6. Decisiones Dejadas al Implementador (Builder)

- Implementación exacta del LRU cache en memoria en `stream-cache.ts` (estructura nativa `Map` vs. helper interno, respetando no agregar dependencias innecesarias).
- Umbrales finos de `minThroughputKbps`, duración de ventana de *stall* y *cooldown* (ajustables por constantes con nombre / variables de entorno).
- Selectores exactos y heurísticas de interceptación de red específicas para la estructura HTML/JS actual de `lacancha.tv` (verificables al iniciar la implementación de la Fase 2).
- Estrategia exacta de orden de fuentes en canales 24/7 cuando exista señal M3U + señal dinámica (por defecto: M3U estables primero, dinámica como respaldo; o dinámica primero si no hay M3U viva).

---

## 7. Verificación y Pruebas

- **Pruebas unitarias (`npm test`)** con todos los `fetch` y navegadores mockeados:
  - `prober.ts`: medición de `throughputKbps`, rechazo de streams lentos y preservación de filtros de codec/entrelazado.
  - `ranker.ts`: confirmación de que un 720p fluido supera a un 1080p saturado y que se mantiene diversidad de hosts.
  - `stream-cache.ts`: deduplicación de peticiones concurrentes (*coalescing*), respeto de TTLs (manifiestos vs. segmentos) y evicción LRU por límite de memoria.
  - `LiveHlsPlayer` / `LiveVideoPlayer`: disparo de failover por *rebuffering* crónico y respeto del *cooldown* sin bucles.
  - `lib/live-tv/sports/`: parsing/mapeo de eventos, aislamiento de fallos en `SportsProviderRegistry`, descarte de streams DRM, coalescing de resolución lazy y *fail-open* en `LiveCatalogService`.
- **Calidad:** `npm run lint` y type-check (`npx tsc --noEmit`) limpios antes de dar cada fase por terminada.
