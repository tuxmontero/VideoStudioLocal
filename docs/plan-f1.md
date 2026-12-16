# Plan F1 — hardware, planificador de encoders, subida y proxies

> Documento de trabajo. Se actualiza al cerrar la fase y se resume en `docs/architecture.md`.
> **Estado: implementado y verificado** (ver «Resultado» al final). Sirve de registro de
> las decisiones tomadas durante F1.

## Alcance

1. **Detección real de hardware** dentro del contenedor (NVENC / QSV / VAAPI / CPU) con
   histórico en SQLite y panel en la UI.
2. **Planificador de carriles**: decide encoder, nodo y argumentos para cada trabajo,
   respetando la concurrencia (`nvenc 2 · qsv 1 · vaapi 1 · cpu 1`) y lo que realmente
   funciona en esta máquina.
3. **Subida de vídeo** en streaming, con hash, `ffprobe`, original inmutable y deduplicado.
4. **Proxies**: proxy 720p, miniatura y waveform como trabajos de cola con progreso real.

Fuera de F1: proyectos/EDL (F2), transcripción (F3), audio/subtítulos/export (F4).

## Esquema de base de datos (migración `0001_hardware_media.sql`)

```sql
-- Un sondeo = una ejecución de gpu-probe. Se guarda histórico para ver regresiones.
CREATE TABLE hardware_probes (
  id            TEXT PRIMARY KEY,
  probed_at     INTEGER NOT NULL,
  ffmpeg_version TEXT,
  gpu_name      TEXT,
  gpu_driver    TEXT,
  gpu_memory_mb INTEGER,
  summary_json  TEXT NOT NULL,   -- {"ok":4,"total":6,"elapsedSeconds":2}
  raw_json      TEXT             -- NDJSON completo, solo para depurar
);

CREATE TABLE hardware_encoders (
  probe_id  TEXT NOT NULL REFERENCES hardware_probes(id) ON DELETE CASCADE,
  encoder   TEXT NOT NULL,       -- h264_nvenc | hevc_qsv | h264_vaapi | libx264 ...
  device    TEXT NOT NULL DEFAULT '',  -- /dev/dri/renderD129 o ''
  lane      TEXT NOT NULL,       -- nvenc | qsv | vaapi | cpu
  status    TEXT NOT NULL,       -- ok | fail
  error     TEXT,
  PRIMARY KEY (probe_id, encoder, device)
);

-- Concurrencia editable por carril (el planificador lee de aquí, no del código).
CREATE TABLE encoder_lanes (
  lane        TEXT PRIMARY KEY,
  concurrency INTEGER NOT NULL CHECK (concurrency >= 0),
  enabled     INTEGER NOT NULL DEFAULT 1,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE videos (
  id            TEXT PRIMARY KEY,
  original_path TEXT NOT NULL,       -- relativo a DATA_DIR; el original NUNCA se mueve
  original_name TEXT NOT NULL,
  sha256        TEXT NOT NULL UNIQUE,
  size_bytes    INTEGER NOT NULL,
  duration_ms   INTEGER,
  width         INTEGER,
  height        INTEGER,
  fps           REAL,
  video_codec   TEXT,
  audio_codec   TEXT,
  rotation      INTEGER NOT NULL DEFAULT 0,
  probe_json    TEXT,
  status        TEXT NOT NULL DEFAULT 'ready',  -- uploading|probing|ready|error
  created_at    INTEGER NOT NULL
);

CREATE TABLE video_derivatives (
  video_id   TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,          -- proxy | thumbnail | waveform
  path       TEXT NOT NULL,          -- relativo a DATA_DIR
  width      INTEGER,
  height     INTEGER,
  size_bytes INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (video_id, kind)
);

CREATE TABLE jobs (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL,        -- prepare_video
  video_id     TEXT REFERENCES videos(id) ON DELETE CASCADE,
  status       TEXT NOT NULL,        -- queued|running|done|error|cancelled
  lane         TEXT,
  progress     REAL NOT NULL DEFAULT 0,
  stage        TEXT,
  error        TEXT,
  payload_json TEXT,
  created_at   INTEGER NOT NULL,
  started_at   INTEGER,
  finished_at  INTEGER
);
CREATE INDEX jobs_status_created ON jobs(status, created_at);
```

Semillas de la migración: `encoder_lanes` con `2/1/1/1` (de `DEFAULT_LANE_CONCURRENCY`).

## Planificador (`apps/server/src/services/encoder-plan.ts`)

Función pura + planificador con estado:

```ts
type JobKind = 'proxy' | 'thumbnail' | 'export';

interface LaneDecision {
  lane: EncoderLane;          // nvenc | qsv | vaapi | cpu
  encoder: string;            // h264_vaapi ...
  device: string | '';        // /dev/dri/renderD129
  args: string[];             // -vaapi_device ..., -c:v ...
  reason: string;             // por qué este carril (se muestra en la UI)
}
```

- Preferencia por tipo: **proxy** → `qsv → vaapi → cpu` (NVENC se reserva para exports,
  como dice `AGENTS.md`); **export** → `nvenc → qsv → vaapi → cpu`; **thumbnail** → `cpu`.
- Solo se ofertan carriles con un encoder `ok` en el último sondeo y `enabled = 1`.
- Si un carril está lleno, se espera (FIFO) o se baja al siguiente según `waitForLane`.
- `forceCpu` (ajuste) ignora la GPU: sirve para comparar calidad y para depurar.
- La decisión se guarda en `jobs.lane` y se emite por WS para el panel Hardware.

## API nueva (REST + eventos)

| Método | Ruta | Uso |
|---|---|---|
| GET | `/api/hardware` | último sondeo, carriles, ocupación en vivo |
| POST | `/api/hardware/probe` | lanza sondeo (202) y emite `hardware.probe.finished` |
| PATCH | `/api/hardware/lanes` | concurrencia/enabled por carril (zod) |
| GET | `/api/videos` | lista paginada (contrato del dataProvider) |
| POST | `/api/videos` | multipart `file`; 201 con vídeo, 409 si el SHA-256 ya existe |
| GET | `/api/videos/:id` | ficha con derivados |
| DELETE | `/api/videos/:id` | exige `{ "confirm": true }`; borra derivados, **el original solo con `purgeOriginal: true`** |
| POST | `/api/videos/:id/prepare` | encola proxy + miniatura + waveform (202 `jobId`) |
| GET | `/api/jobs` | lista con filtros `status`, `type` |
| GET | `/api/jobs/:id` | detalle y progreso |
| POST | `/api/jobs/:id/cancel` | envía señal al grupo de procesos |
| GET | `/media/*` | solo `proxies/` en lectura, con Range (fastify-static) |

Eventos WS: `job.queued|job.progress|job.finished`, `hardware.probe.finished`.

## Subida (no destructiva)

1. `POST /api/videos` con `@fastify/multipart` (límite `MAX_UPLOAD_MB`, por defecto 8192).
2. Se escribe **en streaming** en `uploads/<uuid>/original.<ext>` calculando SHA-256
   (`crypto.createHash` sobre el mismo stream, sin buffer en memoria).
3. `ffprobe -print_format json` → dimensiones, fps, códecs, duración, rotación.
4. Se renombra a su ruta definitiva, `chmod 0444` y se marca `status = 'ready'`.
5. Si el SHA-256 existe: se borra el fichero recién subido y se devuelve 409 con el id
   existente (no se duplica el almacenamiento).
6. Todas las rutas se guardan **relativas** a `DATA_DIR` y se resuelven con
   `resolveSafePath()` (comprueba que el resultado sigue dentro de `DATA_DIR`).

## Proxies, miniatura y waveform

Un solo job `prepare_video`, tres etapas con progreso repartido (75 / 10 / 15 %):

```
proxy:      -i uploads/<id>/original.<ext> -vf scale=-2:1280 -c:v h264_<lane> -b:v 4M
            -c:a aac -b:a 128k -movflags +faststart proxies/<id>/proxy-720.mp4
miniatura:  -ss 00:00:01 -frames:v 1 -q:v 3 proxies/<id>/thumb.jpg
waveform:   -filter_complex showwavespic=s=1600x240:colors=white
            -frames:v 1 proxies/<id>/waveform.png
```

Progreso real con `-progress pipe:1` (`out_time_ms` / duración de origen), cancelación con
señal al **grupo de procesos** (`detached: true` + `process.kill(-pid, 'SIGTERM')`), y
`spawn` con array de argumentos (nunca `shell: true`).

## UI (Refine v5 + shadcn, tema oscuro)

- `dashboard.tsx`: la tarjeta "Fase actual" pasa a F1 y añade accesos a las páginas nuevas.
- `pages/hardware.tsx`: tabla de encoders del último sondeo (✔/✖ + error recortado), GPU
  y FFmpeg detectados, botón **Probar hardware** y edición de concurrencia por carril.
- `pages/videos.tsx`: zona de arrastre + subida con progreso (`XMLHttpRequest` para tener
  `upload.onprogress`), lista con miniatura, duración y botón **Preparar**.
- Estado vacío/error legible si la API está caída o FFmpeg no responde.

## Configuración nueva

| Variable | Defecto | Uso |
|---|---|---|
| `MAX_UPLOAD_MB` | `8192` | límite de subida |
| `GPU_PROBE_PATH` | `/usr/local/bin/gpu-probe.sh` | ruta del sondeo real |
| `PROXY_HEIGHT` | `1280` | altura del proxy (720p vertical) |
| `FORCE_CPU` | `false` | desactiva carriles de GPU |
| `LANE_WAIT_MS` | `30000` | espera máxima por un carril antes de degradar |

## Ficheros previstos

```
apps/server/src/hardware/probe.ts        parseo NDJSON + ejecución del sondeo
apps/server/src/hardware/probe.test.ts
apps/server/src/services/encoder-plan.ts función pura de decisión + FIFO por carril
apps/server/src/services/encoder-plan.test.ts
apps/server/src/services/ffmpeg-runner.ts spawn, -progress, grupo de procesos
apps/server/src/services/jobs.ts         cola SQLite, worker, eventos WS
apps/server/src/routes/hardware.ts
apps/server/src/routes/videos.ts         multipart + validación zod
apps/server/src/routes/jobs.ts
apps/server/src/media/paths.ts           resolveSafePath, rutas de derivados
apps/server/drizzle/0001_hardware_media.sql
apps/web/src/pages/{hardware,videos}.tsx
apps/web/src/lib/api.ts                  cliente tipado común (health, hardware, videos)
packages/shared/src/schemas/{hardware,jobs,videos}.ts
scripts/fixtures/make-sample.sh          genera un 1080x1920 de 10 s para probar
```

## Pruebas

- **Unitarias (toolbox, sin FFmpeg)**: parseo del NDJSON, matriz
  `capacidades × ocupación × kind → carril`, `resolveSafePath` (rutas con `..`, absolutas),
  validación zod de carriles y subidas. `FfmpegRunner` inyectado/fake.
- **Integración (imagen real, con FFmpeg)**: subir el fixture de 10 s → `prepare` →
  `ffprobe` del proxy (720x1280, h264, aac, faststart) → miniatura y waveform existen →
  cancelar un job a mitad y comprobar que no deja ficheros a medias.
- **Manual**: `make up`, subir un vídeo vertical, ver progreso en vivo, matar el
  contenedor a mitad de un job y comprobar que la fila queda `error`/`interrupted`
  (sin bloquear la cola).

## Riesgos y decisiones abiertas

1. **La cola de jobs entra en F1** aunque `AGENTS.md` la sitúa en F2: sin asincronía no
   hay proxies. F1 implementa cola + progreso + cancelar; F2 añade pausa/reanudar y los
   jobs de EDL.
2. **Sondeo reutilizando `gpu-probe.sh --json`** (ya probado en F0) en vez de reescribir
   la detección en TypeScript. El servidor solo parsea NDJSON; el script sigue siendo el
   diagnóstico manual. Evita dos implementaciones que puedan divergir.
3. **Navegación con hash router propio** (`#/`, `#/videos`, `#/hardware`) en lugar de
   añadir `react-router` + `@refinedev/react-router` en F1; se decide el router definitivo
   cuando llegue el editor (F2), donde sí hace falta.
4. **Dependencias nuevas**: `@fastify/multipart` (subida en streaming). Nada más.
5. **Deduplicado por SHA-256**: 409 con el id existente. Si prefieres permitir duplicados
   con nombre distinto, dímelo.

## Resultado

Verificado sobre la imagen real (`videostudio/app:dev`, FFmpeg 6.1.1 de Ubuntu 24.04) con
un `testsrc2` de 1080×1920 y audio:

| Comprobación | Resultado |
|---|---|
| Sondeo al arrancar (sin datos previos) | 4/6 encoders OK: `libx264`, `libx265`, `h264_vaapi`, `hevc_vaapi`; QSV falla en ambos códecs |
| Subida multipart 10,3 MB | 201 en ~1 s, `1080×1920`, 10 000 ms, 30 fps, h264/aac |
| Deduplicado | segunda subida → `409` con el `videoId` existente |
| Extensión no admitida | `.txt` → `400` con la lista de formatos |
| `prepare_video` (10 s) | `done` en ~1,4 s por VAAPI; proxy `720×1280` 30 fps, aac, faststart |
| Derivados | `proxy.mp4`, `thumb.jpg`, `waveform.png` en `proxies/<id>/` |
| Original | `uploads/<id>/original.mp4` con permisos `0444` |
| `/media/` con `Range` | `206 Partial Content`, `accept-ranges: bytes`, `video/mp4` |
| Traversal por `/media` | `403` |
| Cancelación a mitad (60 s) | `running → cancelling → cancelled`, sin procesos FFmpeg ni ficheros parciales |
| Reinicio con job en marcha | el job pasa a `interrupted` y la cola sigue operativa |
| `DELETE` sin `purgeOriginal` | fila fuera, original intacto |
| `DELETE` con `purgeOriginal` | original y derivados borrados |
| UI sin API | tarjeta «Sin conexión con la API», sin pantalla en blanco |

Fallos encontrados y corregidos durante la verificación:

1. **El planificador no pasaba el nodo VAAPI.** Aunque el sondeo devolvía
   `/dev/dri/renderD129`, los argumentos salían sin `-vaapi_device` y FFmpeg abortaba con
   código 251. Corregido en `encoder-plan.ts` y cubierto con un test de regresión que
   compara `globalArgs` con el nodo del sondeo.
2. **Tipos de `error` en el manejador de Fastify.** Los errores de multipart llegan como
   `unknown`; se normalizan a `{ statusCode, message }` antes de responder.

Validación posterior con el **NVIDIA Container Toolkit** instalado (nvidia-ctk 1.20.3,
driver 595.112.07):

| Comprobación | Resultado |
|---|---|
| `docker run --rm --gpus all … nvidia-smi -L` | RTX 500 Ada visible |
| `make host-check` | todo crítico en verde (único aviso: el usuario no está en el grupo `render`) |
| `make check-gpu` | **8/10**: `h264_nvenc`, `hevc_nvenc`, `cuda` y `cuvid` OK; QSV sigue roto; VAAPI OK |
| `make up` | app y whisper arrancan; `/api/health` con BD, FFmpeg, datos y whisper en `ok` |
| Encode NVENC real | 20 s 1080×1920 → 2,0 s (600 frames), h264 + aac, faststart |
| `prepare_video` con GPU | proxy 720×1280 por carril `vaapi`; original intacto |

El carril `nvenc` queda listo para los exports (F4), que es donde el planificador lo
prefiere.