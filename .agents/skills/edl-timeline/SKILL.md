---
name: edl-timeline
description: Modelo de EDL no destructiva de Video Studio (cortes de primera clase, timeline derivada, anclaje de overlays por palabra o tiempo de origen, overlays huérfanos). Úsala al tocar cualquier cálculo de cortes, overlays, subtítulos o historial de versiones.
---

# EDL no destructiva

## Modelo (decidido y aprobado)

- El vídeo original es **inmutable**. Nunca se reescribe ni se recorta en disco.
- La EDL son **cortes** (`edl_cuts`) con `sourceInMs`, `sourceOutMs`, `enabled` y `reason`.
- Los segmentos conservados NO se persisten: se derivan con `deriveTimeline()` en
  `packages/shared/src/edl/timeline.ts`.
- Todas las posiciones son **source time** (ms del original). El tiempo de salida se calcula.
- Activar/desactivar un corte es un `UPDATE` de un booleano, no una reescritura de filas.
- Los **overlays y anotaciones** viven en `edl_overlays`, también en source time, con
  `anchor_kind = 'time' | 'words'`; nunca se guardan ventanas de salida.

## API compartida

```ts
import {
  deriveTimeline,
  mapSourceToOutput,
  mapOutputToSource,
  mapRangeToOutput,
  isRangeRemoved,
  computeOverlayState,
  resolveWordAnchor,
} from '@videostudio/shared';

const timeline = deriveTimeline(cuts, video.durationMs);
timeline.outputDurationMs;                         // duración esperada del render
mapSourceToOutput(timeline, 12_400);               // null si cae dentro de un corte
mapRangeToOutput(timeline, 1_000, 5_000);          // ventana visible en salida o null
isRangeRemoved(cuts, inMs, outMs, durationMs);     // overlay huérfano por corte
computeOverlayState(overlay, { timeline, cuts, sourceDurationMs, words, mediaIds });
```

## Anclaje de overlays

- `anchor_kind = 'words'`: guarda `anchor_word_start_idx`/`anchor_word_end_idx` **y** el
  rango `source_start_ms/source_end_ms` como respaldo.
- `anchor_kind = 'time'`: solo `source_start_ms` + `source_end_ms`.
- Al recalcular: si el rango cae entero dentro de cortes activos → `orphaned = true`,
  `orphan_reason = 'anchor_cut'`. Si falta el medio → `media_missing`; si el ancla no se
  puede resolver → `anchor_missing`. **Nunca se borra**: la UI avisa y permite reanclar.
- Si se re-transcribe y los índices de palabra cambian: `resolveWordAnchor()` usa los
  índices actuales solo si su rango solapa con el rango guardado; si no, conserva el
  rango guardado antes de marcar huérfano.
- Un overlay que cruza un corte se compacta en la salida (mínimo inicio y máximo fin de
  los tramos conservados); solo es huérfano si **todo** su rango desaparece.
- `refreshOrphanFlagsForProject()` actualiza los flags guardados en cada mutación de
  cortes, restauración y guardado de transcripción.

## Historial y deshacer

- Cada mutación (cortes **u** overlays) crea una fila en `edl_versions` con
  `snapshot_json` y `parent_id`.
- El snapshot actual es `{ version: 2, cuts, overlays }`; los snapshots de F2–F4 son un
  array de cortes y se leen como `overlays: []`.
- **Restaurar no viaja al pasado**: añade una versión nueva con el snapshot elegido y
  materializa cortes + overlays en una transacción. `edl_versions` es inmutable.
- `ProjectVersion` expone `cutCount` y `overlayCount`.

## Padding

El padding de los cortes se aplica **al crear el corte** (detección de silencios o corte
manual), no al renderizar. Así el render y la UI ven exactamente el mismo rango.

## Tests obligatorios (ya existen, ampliarlos)

```bash
make test    # packages/shared/test/timeline.test.ts y overlays.test.ts
```

Casos: sin cortes, corte intermedio, cortes solapados/contiguos, cortes fuera de rango,
corte que cubre todo, mapeo origen↔salida, rangos huérfanos, overlays a caballo de un
corte, anclas de palabras re-transcritas, snapshots legados y restauración conjunta.

## Errores típicos

- Persistir segmentos "por comodidad" → vuelve el bug clásico de timeline y EDL
  desincronizadas.
- Aplicar padding en el render → los cortes "se mueven" al activarlos/desactivarlos.
- Usar tiempo de salida en la base de datos → los overlays se descolocan tras el primer corte.
- Borrar un overlay huérfano automáticamente → se pierde trabajo al reactivar un corte.
