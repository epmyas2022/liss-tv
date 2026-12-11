# Diseño: Resiliencia en extracción HLS de Megadede / Embed69

**Fecha:** 2026-12-11  
**Tamaño:** Cambio pequeño  
**Alcance:** `strategies/_shared/embed69/`, `strategies/_shared/extractors/`, tests unitarios correspondientes.

## Intención y por qué

Al resolver streams en Megadede (`/vidurl/...`), a veces falla de forma intermitente con `Could not extract any playable HLS stream` aunque al reintentar minutos o segundos después sí encuentra una URL válida. La prioridad es maximizar que el usuario siempre reciba una URL reproducible válida.

## Objetivos

- Eliminar falsos negativos intermitentes durante la verificación de salud del manifiesto HLS (`verifyHlsManifestHealth`).
- Evitar rechazos `403` causados por enviar un `Referer` desactualizado tras redirecciones o uso de mirrors en extractores.
- Evitar que extractores sin timeout (`voe`, `vidhide`) o el fallback roto de `fetchFlare` en `streamwish` (atado a SoloLatino, ya deshabilitado) desperdicien presupuesto de tiempo.
- Devolver el mejor candidato extraído como último recurso cuando el único fallo de salud sea transitorio (timeout / error de red), en lugar de devolver error al usuario.
- Registrar un resumen claro de qué servidores se intentaron y por qué se descartó cada uno cuando falle por completo.

## No objetivos / Anti-objetivos

- **No objetivo:** Modificar la interfaz `StrategyGetUrl` ni acoplar la UI a proveedores.
- **No objetivo:** Tocar `utils/flaresolverr.ts` ni código de SoloLatino (deshabilitado).
- **No objetivo:** Cambiar de proveedor automáticamente (se diseñará como proyecto independiente).
- **Anti-objetivo:** Devolver streams de CDNs muertos (`isDeadCdn`), `aviso.mp4`, o respuestas `404`/`410` definitivas como fallback.

## Restricciones

- Mantener compatibilidad con todos los consumidores de `strategies/_shared/embed69` y `strategies/_shared/extractors` (`megadede`, `pelismart`, `pelis182`).
- Seguir las reglas de `AGENTS.md` (TypeScript `strict`, sin `any`, tests unitarios con mocks).

## Enfoques considerados

1. **Enfoque A — Endurecimiento quirúrgico secuencial (Elegido):** Arreglar health-check (timeout 8s + 1 reintento + fallback de `Referer`), propagar origen real tras mirrors/redirects, agregar timeouts a `voe`/`vidhide`, quitar fallback `fetchFlare` de `streamwish`, y añadir fallback de último recurso ante fallos transitorios + diagnóstico. Menor riesgo de rate-limit y respeta la prioridad exacta de hosters.
2. **Enfoque B — A + extracción concurrente en lotes de 2–3 embeds:** Más rápido si el hoster #1 cuelga, pero aumenta peticiones simultáneas y riesgo de rate-limit. Descartado por ahora.
3. **Enfoque C — Quitar health-check bloqueante y delegar failover al player:** Más rápido, pero expone al usuario a streams rotos (`aviso.mp4`/404) si el player no conmuta a tiempo. Descartado porque la prioridad es entregar una URL válida.

## Decisiones de diseño

1. **`verifyHlsManifestHealth` (`strategies/_shared/extractors/health.ts`):**
   - Subir timeout de `4_000 ms` a `8_000 ms`.
   - Distinguir resultado definitivo (`404`, `410`, `aviso.mp4`, contenido no-HLS en `200`) de fallo transitorio (timeout, error de red, `5xx`, `429`).
   - Hacer 1 reintento corto (~300 ms) en fallos transitorios.
   - Si el primer intento devuelve `403`, reintentar con el origen del propio `m3u8Url` (si difiere del `referer`) y luego sin `Referer` antes de marcarlo como inválido.
2. **Propagación de `Referer` final y timeouts en extractores (`strategies/_shared/extractors/`):**
   - Agregar `AbortSignal.timeout(8_000)` en `voe.extractor.ts` y `vidhide.extractor.ts`.
   - Eliminar el fallback a `fetchFlare` en `streamwish.extractor.ts` y acotar la búsqueda de mirrors para no consumir el presupuesto total de 60s.
   - Permitir que el resolver conozca el `Referer` efectivo cuando un extractor siguió un redirect o mirror (p. ej. usando el origen del stream/mirror resuelto si aplica), manteniendo compatibilidad con la firma actual de `HosterExtractor`.
3. **Resiliencia y diagnóstico en `vidurl.resolver.ts` (`strategies/_shared/embed69/vidurl.resolver.ts`):**
   - Mientras recorre `prioritizedEmbeds`, si un extractor devuelve un `.m3u8` válido (no `isDeadCdn`) que falla el health-check **solo por error transitorio**, guardarlo como candidato de último recurso (`unverifiedFallback`).
   - Si al terminar todos los grupos no hubo ningún stream confirmado sano pero existe `unverifiedFallback`, devolver ese candidato en lugar de lanzar `NO_STREAMS`.
   - Si finalmente se lanza `NO_STREAMS`, incluir en `console.warn` el resumen de servidores evaluados y el motivo de descarte.

## Lo que queda para la implementación

- Definir la estructura interna exacta del resultado del health-check (`healthy | transient_failure | dead`) manteniendo la firma pública de `verifyHlsManifestHealth` retrocompatible para `pelis182` y tests existentes.
- Escribir tests unitarios cubriendo: timeout transitorio con fallback, recuperación de `403` con `Referer` alternativo, timeouts en `voe`/`vidhide`, y ausencia de llamada a `fetchFlare` en `streamwish`.
