# Plan F2 — proyectos, EDL, silencios y control de la cola

> Documento de trabajo. Se actualiza al cerrar la fase y se resume en `docs/architecture.md`.
> **Estado: propuesta pendiente de aprobación.** Nada de esto está implementado todavía.

## Alcance

1. **Proyectos**: un proyecto ata un vídeo de la biblioteca a una EDL con nombre propio.
2. **EDL**: cortes de primera clase (`sourceInMs`, `sourceOutMs`, `enabled`, `reason`) y
   timeline **derivada** en cada lectura con `deriveTimeline()`. Nada de segmentos
   persistidos.
3. **Detección de silencios** con `silencedetect`, presets suave/normal/agresivo, padding
   al crear el corte y umbral adaptado a grabaciones muy bajas. La detección **propone**;
   aplicar los cortes es una acción explícita.
4. **Pausa y reanudación** de trabajos (`SIGSTOP`/`SIGCONT` al grupo de procesos), que F1
   dejó fuera a propósito.
5. **Historial de la EDL**: cada mutación deja una versión inmutable y se puede restaurar.

Fuera de F2: transcripción y edición por texto (F3), audio/subtítulos/export (F4),
overlays (F4b), grabación (F5), proveedores de IA (F6).

## Decisiones que conviene discutir antes de escribir código

1. **Un proyecto por vídeo** (`videos.id` único en `projects`). Un monólogo = una toma =
   un proyecto. Relajar esto luego es quitar un índice, no reescribir nada.
2. **La detección no toca la EDL.** El job guarda rangos candidatos en
   `silence_detections`; `POST .../silences/:id/apply` es el que crea cortes, y solo los
   que la persona usuaria haya dejado marcados.
3. **Historial lineal, sin pila de rehacer.** Restaurar una versión **añade** una versión
   nueva con ese snapshot. Es inmutable, se entiende de un vistazo y evita punteros
   `current_version_id` con ramas. `edl_versions` nunca se edita.
4. **Pausa con señales al grupo**, no re-codificando. `SIGSTOP` congela FFmpeg sin perder
   el trabajo; `SIGCONT` sigue. Un job pausado que sobrevive a un reinicio no puede
   reanudarse (el proceso ya no existe): al arrancar se marca `interrupted`, igual que
   `running`.
5. **El umbral de silencio se adapta a la grabación**, no al revés: si el nivel medio es
   muy bajo (`volumedetect` < -45 dB), se sube la ganancia **solo en el análisis**. El
   original nunca se normaliza ni se toca.

## Esquema de base de datos (migración `0002_projects_edl.sql`)

```sql
CREATE TABLE projects (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  video_id       TEXT NOT NULL UNIQUE REFERENCES videos(id) ON DELETE CASCADE,
  silence_preset TEXT NOT NULL DEFAULT 'normal',   -- soft | normal | aggressive
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

-- Fuente de verdad de la edición. Todo en source time (ms del original).
CREATE TABLE edl_cuts (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_in_ms  INTEGER NOT NULL CHECK (source_in_ms >= 0),
  source_out_ms INTEGER NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,
  reason        TEXT NOT NULL CHECK (reason IN
                  ('silence', 'filler', 'retake', 'manual', 'text_selection')),
  payload_json  TEXT,          -- parámetros de detección, origen del corte manual…
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  CHECK (source_out_ms > source_in_ms)
);

CREATE INDEX edl_cuts_project_in ON edl_cuts(project_id, source_in_ms);

-- Inmutable: una foto de los cortes por mutación. Restaurar = insertar otra.
CREATE TABLE edl_versions (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id    TEXT REFERENCES edl_versions(id),
  snapshot_json TEXT NOT NULL,   -- [{id, sourceInMs, sourceOutMs, enabled, reason}]
  label        TEXT,             -- "manual", "silencios: normal", "restaurar v3"
  created_at   INTEGER NOT NULL
);

CREATE INDEX edl_versions_project ON edl_versions(project_id, created_at DESC);

-- Evidencia de una pasada de detección. Los rangos NO son cortes hasta que se aplican.
CREATE TABLE silence_detections (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  job_id      TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  preset      TEXT NOT NULL,
  params_json TEXT NOT NULL,     -- {noiseDb:-35, minDurationMs:450, paddingMs:100, gainDb:0}
  ranges_json TEXT NOT NULL,     -- [{startMs, endMs, durationMs}] ya con padding
  mean_volume_db REAL,
  applied_at  INTEGER,           -- null mientras solo es una propuesta
  created_at  INTEGER NOT NULL
);
```

Y sobre `jobs`, dos cambios mínimos:

```sql
ALTER TABLE jobs ADD COLUMN paused_at INTEGER;   -- para auditar cuánto estuvo pausado
-- El estado 'paused' entra en el CHECK de status (migración recreando la tabla, como exige SQLite).
```

## Aritmética de silencios (nueva, en `packages/shared`)

`packages/shared/src/edl/silence.ts`, todo funciones puras y testeables sin FFmpeg:

```ts
export const SILENCE_PRESETS = {
  soft:       { noiseDb: -40, minDurationMs: 700, paddingMs: 150 },
  normal:     { noiseDb: -35, minDurationMs: 450, paddingMs: 100 },
  aggressive: { noiseDb: -30, minDurationMs: 300, paddingMs: 60  },
} as const;

parseSilenceOutput(stderr: string): Array<{ startMs: number; endMs: number }>
// empareja silence_start/silence_end; si el vídeo acaba en silencio, cierra con duración

planSilenceCuts(ranges, preset, sourceDurationMs): Array<{ sourceInMs; sourceOutMs }>
// aplica padding AL CREAR el corte, descarta < MIN_CUT_MS (120 ms) y evita solapes

pickAnalysisGain(meanVolumeDb: number | null): number
// 0 si el nivel es razonable; +(-35 - mean) dB si es una grabación muy baja
```

El padding se aplica al crear el corte, nunca al renderizar (regla de `edl-timeline`).

## API

| Método y ruta | Uso |
|---|---|
| `GET /api/projects` | lista con nombre, vídeo, nº de cortes, duración de salida |
| `POST /api/projects` | `{ videoId, name? }` → 201; 409 si el vídeo ya tiene proyecto |
| `GET /api/projects/:id` | proyecto + `cuts` + `timeline` ya derivada |
| `PATCH /api/projects/:id` | renombrar y cambiar `silencePreset` |
| `DELETE /api/projects/:id` | borra proyecto, cortes y versiones; el vídeo queda intacto |
| `POST /api/projects/:id/cuts` | corte manual `{ sourceInMs, sourceOutMs }`; valida rango |
| `PATCH /api/projects/:id/cuts/:cutId` | mover bordes y/o `enabled` |
| `DELETE /api/projects/:id/cuts/:cutId` | borrar un corte |
| `POST /api/projects/:id/cuts/bulk` | `{ ids, enabled }` para activar/desactivar en bloque |
| `POST /api/projects/:id/silences/detect` | `{ preset? }` → 202 `{ jobId }` |
| `GET /api/projects/:id/silences` | últimas detecciones con sus rangos |
| `POST /api/projects/:id/silences/:detectionId/apply` | `{ ranges? }` → crea cortes en transacción |
| `GET /api/projects/:id/versions` | historial inmutable |
| `POST /api/projects/:id/versions/:versionId/restore` | añade versión con ese snapshot |
| `POST /api/jobs/:id/pause` · `POST /api/jobs/:id/resume` | pausa/reanuda; 409 si el estado no lo permite |

Reglas de validación compartidas (`zod` + comprobaciones de negocio):

- `0 <= sourceIn < sourceOut <= video.durationMs`.
- Un corte de menos de `MIN_CUT_MS` (120 ms) se rechaza: sonaría a chasquido.
- `enabled` es un booleano; desactivar no borra nada.
- Aplicar silencios exige que el vídeo esté `ready` y que la detección sea del proyecto.
- Toda mutación de cortes va en transacción y termina con `INSERT` en `edl_versions`.

## Trabajos

- `detect_silence`: nuevo `JobType`. Corre sin carril de encoder (solo audio, CPU):
  `ffmpeg -vn -af volumedetect` para el nivel medio y después
  `-af silencedetect=noise=-35dB:d=0.45 -f null -`. Progreso por etapas
  (`nivel` 0-15 %, `silencios` 15-100 %).
- `FfmpegRunner` gana dos opciones: `logLevel` (necesita `info` para leer
  `silence_start`, porque hoy fija `error`) y `onSpawn(controls)` para exponer
  `pause()`/`resume()` sobre el grupo de procesos.
- `JobRunner` gana `pause(id)`/`resume(id)`: `running → paused` (SIGSTOP),
  `paused → running` (SIGCONT), `queued → paused` (se salta el despacho),
  `paused → queued`. Cancelar un job pausado hace `SIGCONT` y luego `SIGTERM`.
- `markOrphansInterrupted()` pasa a marcar también `paused`.

## UI

- `#/projects`: lista de proyectos con miniatura, duración original → resultado y nº de
  cortes. Alta desde cualquier vídeo de la biblioteca.
- `#/projects/:id` (editor mínimo de F2):
  - Reproductor del **proxy** (nunca el original) con `Range`, más barra de timeline
    hecha con divs: verde = conservado, rojo = cortado, clic para saltar al corte.
  - Tabla de cortes: motivo, rango, duración, casilla de activado, borrar.
  - Botón **Detectar silencios** con selector de preset; al terminar, los candidatos se
    pintan en la timeline y aparecen con casilla para aplicar.
  - Resumen fijo: duración original, eliminada y resultante (`timeline.outputDurationMs`).
  - Historial con «Restaurar» y confirmación.
- El router por hash acepta un parámetro (`#/projects/:id`) sin dependencias nuevas.

## Ficheros

```
packages/shared/src/edl/silence.ts                 presets, parseo y planificación de cortes
packages/shared/src/schemas/projects.ts            contratos zod de proyectos y EDL
packages/shared/src/schemas/jobs.ts                + 'paused', + 'detect_silence'
apps/server/drizzle/0002_projects_edl.sql
apps/server/src/db/{projects,edl,versions}.ts
apps/server/src/db/jobs.ts                         pause/resume, orphans con paused
apps/server/src/services/silence.ts                handler del job + llamada a FFmpeg
apps/server/src/services/jobs.ts                   pause/resume, procesos pausables
apps/server/src/services/ffmpeg-runner.ts          logLevel y controles de proceso
apps/server/src/services/projects.ts               reglas de negocio y transacciones
apps/server/src/routes/{projects,jobs}.ts
apps/web/src/pages/projects.tsx                    lista
apps/web/src/pages/project-editor.tsx              editor, timeline y cortes
apps/web/src/lib/router.ts                         rutas con parámetro
apps/server/test/{silence,silence-parse,projects,jobs-pause}.test.ts
```

## Pruebas

- **Unitarias (toolbox, sin FFmpeg)**
  - `parseSilenceOutput` con stderr real de FFmpeg: silencio al principio, en medio, al
    final (sin `silence_end`) y varias pasadas.
  - `planSilenceCuts`: padding, descarte por duración mínima, solapes y rangos fuera de la
    duración del vídeo.
  - `pickAnalysisGain`: nivel normal → 0; nivel muy bajo → ganancia positiva.
  - Validación de cortes: límites, `out <= in`, menos de 120 ms, fuera de duración.
  - Versiones: mutar → snapshot nuevo con `parent_id`; restaurar → versión nueva, misma
    EDL.
  - Pausa: `running → paused → running`, y `queued → paused → queued` con un runner falso.
- **Integración (imagen real)**
  - Fixture `3 s tono + 2 s silencio + 3 s tono + 2 s silencio + 2 s tono`: detectar
    silencios → 2 rangos → aplicar → `outputDurationMs` ≈ 8 000 ms (±100 ms).
  - Pausar un `prepare_video` a mitad, comprobar progreso congelado, reanudar y terminar.
  - Restaurar una versión anterior y verificar que los cortes vuelven al snapshot.
- **Manual**: `make dev`, crear proyecto, detectar, aplicar, desactivar un corte y ver
  cómo cambia la duración resultante; recargar y comprobar que la EDL persiste.

## Riesgos

1. **`silencedetect` necesita `-loglevel info`.** Con el `error` actual no imprime nada.
   Es el motivo de añadir `logLevel` al runner en vez de duplicar un ejecutor.
2. **`SIGSTOP` bloquea el grupo entero**, también los hilos de FFmpeg: es lo que queremos,
   pero hay que `SIGCONT` antes de cancelar o el proceso queda colgado.
3. **La duración de salida no se renderiza todavía.** En F2 se compara `deriveTimeline()`
   con la duración de los segmentos; la verificación en vídeo real llega en F4.
4. **Un proyecto por vídeo** puede quedarse corto si quieres dos versiones de la misma
   toma; se resuelve quitando el `UNIQUE` y añadiendo selector, sin migrar datos.
5. **Detección sobre el original**: decodifica solo audio (`-vn`), pero un máster de 1 h
   tarda. Se resuelve con `-t`/streaming en F4 si aparece.

---

## Resultado (cerrado)

Implementado y verificado con la imagen real (`videostudio/app:dev`, FFmpeg 6.1.1, sin GPU:
carril CPU):

- **Esquema**: migración `0002_projects_edl.sql` aplicada sobre una base de F1 real sin
  pérdida de datos (1 vídeo y 1 job conservados, `foreign_key_check` limpio). `jobs` se
  recreó con `paused` y `paused_at`.
- **Fixture**: 12 s (3 s tono + 2 s silencio + 3 s tono + 2 s silencio + 2 s tono).
  Detección normal: `mean_volume -27,3 dB`, rangos 3,02–5,02 y 7,01–9,01; aplicar →
  2 cortes, salida **8 406 ms** (8 000 + 2×100 ms de padding + bordes reales del detector),
  3 segmentos. Desactivar un corte → 10 203 ms. Restaurar la versión de creación → 0 cortes
  y 12 000 ms, con una versión nueva (total 4).
- **API**: alta de proyecto 201, duplicado 409, corte de 50 ms 400, aplicar dos veces 409.
- **Pausa**: `prepare_video` de 90 s pausado al 18 %; progreso congelado durante 3 s;
  reanudado hasta `done` al 100 %. Job en cola: `paused → queued → cancelled`.
- **UI**: `#/projects` y `#/projects/:id` verificadas con Chrome headless; timeline con
  conservado en verde y cortes en rojo, candidatos con casilla, resumen y historial.
- **Tests**: 27 en `packages/shared` (13 nuevos de silencios) y 41 en `apps/server`
  (13 nuevos de proyectos y pausa). `make typecheck` y `make test` en verde.

Decisiones que se mantuvieron: un proyecto por vídeo, historial lineal (restaurar añade
versión) y detección que solo propone. El padding se aplica al crear el corte; el detector
trabaja con `-loglevel info` y ganancia solo en el análisis.

Pendiente conocido: la duración de salida aún no se renderiza (F4). Tras instalar el
NVIDIA Container Toolkit se validó la pila completa con GPU: `make up`, sondeo 8/10 con
NVENC, proxy por VAAPI y el mismo flujo de proyecto, detección y aplicación (8 406 ms).
