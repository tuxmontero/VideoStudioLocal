---
name: edl-timeline
description: Modelo de EDL no destructiva de Video Studio (cortes de primera clase, timeline derivada, anclaje de overlays por palabra o tiempo de origen, overlays huérfanos). Úsala al tocar cualquier cálculo de cortes, overlays, subtítulos o historial de versiones.
---

# EDL no destructiva

## Modelo (decidido y aprobado)

- El vídeo original es **inmutable**. Nunca se reescribe ni se recorta en disco.
- La EDL son **cortes** (`edl_cuts`) con `sourceInMs`, `sourceOutMs`, `enabled` y `reason`.
- Los segmentos conservados NO se persisten: se derivan con `deriveTimeline()` en `packages/shared/src/edl/timeline.ts`.
- Todas las posiciones son **source time** (ms del original). El tiempo de salida se calcula.
- Activar/desactivar un corte es un `UPDATE` de un booleano, no una reescritura de filas.

## API compartida

```ts
import { deriveTimeline, mapSourceToOutput, mapOutputToSource, isRangeRemoved } from '@videostudio/shared';

const timeline = deriveTimeline(cuts, video.durationMs);
timeline.outputDurationMs;              // duración esperada del render
mapSourceToOutput(timeline, 12_400);    // null si cae dentro de un corte
isRangeRemoved(cuts, inMs, outMs, durationMs); // overlay huérfano
```

## Anclaje de overlays

- `anchor_kind = 'words'`: guarda `anchor_word_start_id`/`anchor_word_end_id` **y** el rango `source_ms` como respaldo.
- `anchor_kind = 'time'`: solo `anchor_source_ms` + `duration_ms`.
- Al recalcular: si el rango cae entero dentro de cortes activos → `orphaned = true`, `orphan_reason = 'anchor_cut'`. **Nunca se borra**: la UI avisa y permite reanclar.
- Si se re-transcribe, los `word_id` cambian: re-resuelve por el rango de tiempo guardado antes de marcar huérfano.

## Historial y deshacer

- Cada mutación crea una fila en `edl_versions` con `snapshot_json` y `parent_id`.
- Deshacer/rehacer mueve `projects.current_version_id` y materializa el snapshot en las tablas de trabajo dentro de **una transacción**.
- Nunca edites `edl_versions` existentes: son inmutables.

## Padding

El padding de los cortes se aplica **al crear el corte** (detección de silencios o corte manual), no al renderizar. Así el render y la UI ven exactamente el mismo rango.

## Tests obligatorios (ya existen, ampliarlos)

```bash
make test    # packages/shared/test/timeline.test.ts
```

Casos que deben seguir pasando: sin cortes, corte intermedio, cortes solapados/contiguos, cortes fuera de rango, corte que cubre todo, mapeo origen↔salida, rangos huérfanos.

## Errores típicos

- Persistir segmentos "por comodidad" → vuelve el bug clásico de timeline y EDL desincronizadas.
- Aplicar padding en el render → los cortes "se mueven" al activarlos/desactivarlos.
- Usar tiempo de salida en la base de datos → los overlays se descolocan tras el primer corte.