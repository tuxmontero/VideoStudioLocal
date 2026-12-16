# Arquitectura

La fuente de verdad de las reglas es `AGENTS.md`. Este documento explica cómo encajan
las piezas y dónde mirar cuando algo falla.

## Vista general

```
┌──────────────────────────────┐        ┌────────────────────────────┐
│ app (Ubuntu 24.04)           │        │ whisper (CUDA + cuDNN)     │
│  Fastify 5  ·  /api /ws /sse │◀──────▶│  FastAPI + faster-whisper  │
│  SQLite (better-sqlite3)     │  HTTP  │  :8000 (solo red interna)  │
│  FFmpeg 6.1 (NVENC/QSV/VAAPI)│        └────────────────────────────┘
│  Remotion (Chrome headless)  │
└──────────────┬───────────────┘
               │ bind mount
        ${DATA_DIR} (~/VideoStudio)
```

- **app** sirve el frontend compilado y la API en `127.0.0.1:3000`.
- **whisper** no publica puertos: solo lo alcanza `app` por la red de Compose.
- **toolbox** (perfil `tools`) aporta Node + pnpm para instalar, testear y sincronizar
  agentes sin instalar nada en el host.
- **ollama** es opcional (perfil `ollama`) y nunca arranca por defecto.

## Flujo de una edición

1. Se sube el vídeo a `uploads/`; el original es **inmutable**.
2. Se generan proxies 720p y miniaturas en `proxies/` (F1).
3. El editor escribe **cortes** en `edl_cuts` (source time, con `enabled`).
4. `deriveTimeline()` calcula los segmentos conservados; no se persisten.
5. La transcripción (F3) aporta palabras con timestamps para editar por texto.
6. El render (F4) usa la misma EDL y la misma composición de Remotion que la preview.
7. Los exports van a `exports/`; nunca se sobrescribe un original.

## Base de datos

SQLite en `${DATA_DIR}/db/videostudio.db` con WAL. Las migraciones son SQL plano en
`apps/server/drizzle/*.sql` y se aplican en orden con el runner propio
(`apps/server/src/db/migrate.ts`), que registra cada una en `__migrations`.

El esquema completo (settings, hardware, videos, media, projects, EDL y versiones,
transcripción, jobs, presets, exports, markers, proveedores de IA) se implementa fase a
fase. F0 crea `settings` y `__migrations`; F1 añade `hardware_probes`,
`hardware_encoders`, `encoder_lanes`, `videos`, `video_derivatives` y `jobs`;
F2 añade `projects`, `edl_cuts`, `edl_versions` y `silence_detections`, y amplía
`jobs` con el estado `paused` y `paused_at`; F3 añade `transcripts` y
`transcript_words` (índice de palabras en source time y marca de muletilla); F4 añade
`subtitle_styles`, `project_output_settings` (subtítulos y audio por proyecto) y
`exports`; F4b añade `media_assets` (biblioteca de imágenes/clips) y `edl_overlays`
(overlays de medios y anotaciones vectoriales en source time); F5 añade `markers`
(notas y tomas falsas ligadas al vídeo) y `teleprompter_scripts`; F6 añade
`ai_providers` (claves cifradas AES-256-GCM con `db/secret.key`) y `ai_suggestions`; F7 añade
`advanced_json` en `project_output_settings` (branding/transición), `project_automations`
(receta de autoedición) y `watch_imports` (carpeta vigilada); los ajustes de watch se
guardan en `settings` (clave `watch_folder`).

## Pipeline de F1

```
subida ──▶ temp/<id>.part ──SHA-256──▶ uploads/<id>/original.<ext> (0444)
                                             │
                        ffprobe (duración, tamaño, fps, códecs, rotación)
                                             │
                       prepare_video (job) ──┤
                                             ├─ proxy.mp4     720x1280 · carril del planificador
                                             ├─ thumb.jpg     1 fotograma al 10 %
                                             └─ waveform.png  showwavespic 1600x240
```

- **Original inmutable**: se escribe una vez y se marca `0444`; la app nunca lo abre en
  escritura. Todo lo demás son derivados regenerables en `proxies/<id>/`.
- **Deduplicado**: si el hash ya está en la biblioteca se responde `409` con el `videoId`
  existente y no se duplica el fichero.
- **Carriles**: `planEncoder` es una función pura (`capacidades × carriles × ocupación`)
  que devuelve encoder, nodo y argumentos. `LaneScheduler` reserva el hueco en el mismo
  tick, sin `await` entre decidir y reservar. Proxies: `qsv → vaapi → cpu`; exports:
  `nvenc → qsv → vaapi → cpu`.
- **Cancelación**: `FfmpegRunner` arranca FFmpeg `detached` y mata el **grupo** con
  `SIGTERM` y `SIGKILL` a los 3 s; el handler borra los ficheros a medias.

## Pipeline de F2

```
proyecto ──▶ edl_cuts (source time) ──deriveTimeline()──▶ segmentos + duración de salida
                   ▲                    │
   detección ──────┘ (solo al aplicar)   └── cada mutación guarda una edl_version

detect_silence (job) ──▶ volumedetect ──▶ silencedetect ──▶ silence_detections (propuesta)
```

- **Un proyecto por vídeo**: un monólogo es una toma. Quitar el `UNIQUE` de
  `projects.video_id` permite varias ediciones sin migrar datos.
- **La detección no edita**: guarda rangos candidatos con su preset y parámetros; aplicar
  los convierte en cortes en una transacción y deja versión.
- **Historial lineal**: cada mutación inserta una `edl_version` con `parent_id`;
  restaurar **añade** otra versión con ese snapshot en vez de mover un puntero.
- **Padding al crear**: `planSilenceCuts()` aplica el margen al rango detectado y descarta
  cortes por debajo de 120 ms; al renderizar no se añade nada.
- **Grabaciones muy bajas**: si el nivel medio es inferior a −45 dB, la ganancia se aplica
  solo al análisis (`volume=...` antes de `silencedetect`); el original no se toca.
- **Pausa**: `SIGSTOP` al grupo de procesos congela FFmpeg; `SIGCONT` lo reanuda. Un job
  pausado que sobrevive a un reinicio se marca `interrupted`.

## Pipeline de F3

```
original (uploads/<id>/original.mp4)
        │  POST /v1/transcribe  { path, language }  (NDJSON en streaming)
        ▼
worker whisper ── modelo small + int8_float16 (CUDA) ── word_timestamps
        │  {"type":"progress"} por segmento · {"type":"result"} al final
        ▼
job transcribe ──▶ transcripts + transcript_words (transacción, reemplaza)
        │
        ├─ selección de palabras ──selectionToRange()──▶ corte text_selection
        └─ muletillas marcadas ──mergeFillerRanges()────▶ cortes filler
```

- **Un job HTTP en streaming**, no asíncrono en el worker: el servidor lee NDJSON
  con `fetch`, valida cada evento con zod y actualiza el progreso del job. Cancelar
  corta la petición y el worker deja de iterar segmentos; no queda transcripción a
  medias. Si se cancela una re-transcripción, la anterior sigue intacta.
- **Una transcripción por vídeo**: `transcripts.video_id` es `UNIQUE`; guardar
  reemplaza cabecera y palabras en una transacción. Los cortes referencian tiempo,
  no palabras, así que re-transcribir no los toca.
- **Pausa no disponible**: un flujo HTTP no se congela como FFmpeg; `pause` responde
  409 y la UI ofrece cancelar. Solo puede correr una transcripción a la vez (VRAM).
- **Muletillas al guardar**: `annotateFillers()` normaliza (minúsculas, sin tildes
  ni puntuación) y marca `is_filler`; quitar muletillas es siempre una acción
  explícita. Los cortes `filler` agrupan muletillas separadas por ≤250 ms y omiten
  rangos ya cubiertos por cortes activos.
- **Corte por texto**: `selectionToRange()` abarca las palabras elegidas con padding
  (80 ms por defecto) acotado a las palabras vecinas; rechaza índices inválidos y
  selecciones menores que `MIN_CUT_MS`. Repetir la misma selección devuelve
  `created: 0, skipped: 1`.
- **PyAV fijado a `<19`**: faster-whisper 1.2 todavía pasa `metadata_errors` a
  `av.open`, argumento que PyAV 19 eliminó. El worker decodifica el original
  directamente con PyAV sin WAV intermedio. Un original sin pista de audio devuelve
  un resultado válido con 0 palabras, no un error.
## Pipeline de F4

```
proyecto ──▶ snapshot params (timeline + estilo + audio + palabras + música)
                │
        export_video (job, carril export: nvenc → qsv → vaapi → cpu)
                │
   render-worker (Remotion, hijo en su grupo de procesos, ProRes HQ sin audio)
                │
   FFmpeg audio: atrim/concat ──▶ EQ+compresor / afftdn / música+ducking
                               ──▶ loudnorm −14 LUFS (2 pasadas) ──▶ AAC
                │
   FFmpeg encode: ProRes + AAC ──▶ h264 del carril + faststart ──▶ exports/<id>.mp4
```

- **Preview ↔ render**: `buildExportProps()` (shared) convierte la EDL en segmentos a
  30 fps y subtítulos en tiempo de salida; la preview usa `@remotion/player` con
  `VideoComposition` y el render el mismo componente vía `render-worker`.
- **Subtítulos**: `mapWordsToOutput()` recorta palabras a los tramos conservados y
  `buildCaptionCues()` agrupa por frase, pausa, palabras y caracteres. Estilos presets
  (`clasico`, `caja`, `impacto`) o guardados en `subtitle_styles`; fuente permitida solo
  del catálogo instalado (`Inter`, `Liberation Sans`, `DejaVu Sans`).
- **Render controlable**: `RemotionRenderWorker` lanza `render-worker.js` con
  `detached: true` y lee NDJSON de progreso por stdout; pausa con `SIGSTOP` al grupo y
  cancelación con `SIGTERM`/`SIGKILL`, igual que FFmpeg. El render usa el **original**
  servido en `/original/` (solo lectura local), no el proxy.
- **Audio**: el corte se hace con `atrim` por segmento + `concat`; `afftdn` opcional
  (DeepFilterNet queda fuera por ahora), `highpass` + `equalizer` + `acompressor`,
  música opcional con `volume` y `sidechaincompress` (voz como sidechain) y
  `loudnorm` en dos pasadas (medir `print_format=json` → `measured_*`). Si el original no
  tiene audio se exporta vídeo solo (o solo música si hay).
- **Encode final**: FFmpeg muxea ProRes + AAC con `planEncoder({kind:'export'})`
  (`-cq 23` NVENC / `-crf 20` CPU), `-pix_fmt yuv420p -r 30 -movflags +faststart` a un
  `.part.mp4` que se renombra al terminar. Temporales en `temp/exports/<id>` se borran
  siempre. Un solo export activo por proyecto.
- **Imagen app**: compila y despliega `@videostudio/remotion`, e incluye Chrome Headless
  Shell en `/app/node_modules/.remotion` (caché que busca Remotion desde `cwd=/app`) y
  `fonts-inter`.

## Pipeline de F4b

```
media_assets (imagen/clip en media/library/<id>/)
        │
proyecto ──▶ edl_overlays (ancla tiempo | palabras, source time)
        │        │
        │        ├─ computeOverlayState() ──▶ ventana de salida | huérfano (anchor_cut/media_missing/anchor_missing)
        │        └─ snapshot v2 { cuts, overlays } ──▶ edl_versions
        ▼
buildExportProps() ──▶ RenderOverlay[] (frames de salida, URLs /library)
        ├─ MonologuePlayer (preview)
        └─ render-worker (export): OverlayLayer + AnnotationShape + CaptionOverlay
```

- **Biblioteca**: `media/library/<id>/` con `asset.<ext>` y `thumb.jpg`; servida en
  solo lectura por `/library/` con Range. Subida con SHA-256 único, ffprobe y miniatura
  (FFmpeg un fotograma); borrar está bloqueado con `409` si algún overlay la usa.
- **Overlays en source time**: `edl_overlays` + `config_json` validado por zod
  (`MediaOverlayConfig` o `AnnotationConfig`). Layouts `fullscreen`, `pip`,
  `split_top`, `split_bottom` y `free`; animaciones `none`/`fade`/`slide_up`/`pop`;
  anotaciones SVG `arrow`, `circle`, `rectangle`, `underline`, `highlight`.
- **Huérfanos**: `refreshOrphanFlagsForProject()` recalcula en cada mutación de cortes,
  restauración y guardado de transcripción; `computeOverlayState()` vuelve a resolver
  anclas de palabras por tiempo guardado si se re-transcribe. Nunca se borran solos.
- **Snapshot de versiones v2**: `{ version: 2, cuts, overlays }`; los snapshots F2–F4
  (array) se leen como cortes sin overlays.
- **Composición**: `OverlayLayer` pinta media (Img/OffthreadVideo con Loop) y
  anotaciones; cuando hay un split activo, `VideoComposition` reencuadra el vídeo base en
  la mitad opuesta. Orden: base → overlays → anotaciones → subtítulos. El export guarda
  los overlays resueltos en `params_json` y el render los pide por
  `http://127.0.0.1:PORT/library/...`. Sin audio de clips overlay (decisión de F4b).

## Pipeline de F5

```
cámara + micro ──getUserMedia──▶ canvas 1080×1920@30 ──captureStream(30)──┐
                                                                    MediaRecorder(WebM)
                                                                         │ chunks ~2 s
navegador ──POST /api/recordings/:id/chunks──▶ temp/recordings/<id>.part (append)
                                                                         │ finish
   remux si falta duración (WebM live) → ffprobe → SHA-256 → uploads/<id>/original.<ext> (0444)
                                                                         │
        markers (M retake / N note) + project (opcional) + prepare_video (job)
                                                                         │
                                                    editor: pines + «Cortar toma» (cut retake)
```

- **Normalización**: el canvas recorta con `cover` a 1080×1920 a 30 fps; el espejo se
  aplica al canvas (preview y grabación coinciden). Sin pausa de grabación en F5.
- **Sesiones**: en memoria + `temp/recordings/<id>.part`; chunks multipart
  secuenciales, límite por chunk 64 MB y total `MAX_UPLOAD_MB`; un chunk fallido queda
  al frente de la cola para reintentar. Si el servidor reinicia, la sesión da 404.
- **WebM de MediaRecorder**: suele no traer duración y reportar `r_frame_rate 1000`;
  `RecordingsService.finish()` hace un remux `-c copy` para fijar duración y normaliza
  el fps a 30 si el sonda devuelve >120. El proxy aplica `fps=30,scale=…`.
- **Marcadores**: `markers` (kind `retake|note|highlight`, `time_ms`, `end_ms`
  opcional) en source time; `clampMarkersToDuration()` los acota al finalizar.
  `POST /api/projects/:id/markers/:markerId/cut` crea un corte `reason: 'retake'` con
  `payload: { markerId }` dentro de la transacción y versión normales.
- **Teleprompter**: guiones CRUD en SQLite; scroll con `requestAnimationFrame` y
  ajustes de velocidad/letra/espejo en `localStorage`.

## Pipeline de F6

```
#/ai (proveedores)                         editor → Sugerencias IA
proveedor: tipo/base_url/key cifrada       POST /api/projects/:id/suggestions
  │ test: /models + chat mínimo              │ consentimiento 🔴 (428 si falta)
  │ chat SSE (delta/done/error)              │ trocear por contextTokens
  ▼                                          ▼
OpenAICompatibleProvider ◀── generateStructured (json_schema → fallback 1 reintento + zod)
  │                                          │
  └─ timeout/reintentos 5xx/red              ▼
                                         ai_suggestions (proposed)
                                              │ aplicar (cuts/overlays) → ProjectService
                                              ▼
                                         versión nueva en edl_versions
```

- **Proveedores**: `openrouter`, `opencode`, `ollama`, `llamacpp`, `custom`; varias
  instancias por tipo. Clave cifrada con AES-256-GCM y clave maestra local
  `db/secret.key` (0600); la API solo expone `hasKey` y `keyMasked` (`****abcd`).
- **Alcance de red**: `classifyNetworkScope(baseUrl)` → `local` (loopback,
  `host.docker.internal`), `lan` (RFC1918/ULA/`.local`/`.lan`…) o `internet`.
  Enviar contenido del proyecto a Internet exige `confirmInternet: true` o
  `allowInternetTranscripts`; si no, `428 confirm_internet_required` sin petición
  saliente.
- **Errores**: 4xx accionables sin reintento (salvo 429), 5xx/red con backoff (500 ms,
  1 s), timeout por proveedor; logs solo con ids/tipo/modelo/latencia/tokens.
- **Salida estructurada**: `json_schema` estricto; si el proveedor lo rechaza (400/422)
  o el JSON/zod falla, un único reintento con instrucciones + error zod y sin
  `response_format`. Todo payload se valida con zod antes de guardarse.
- **SSE**: `POST /api/ai/providers/:id/chat/stream` reenvía deltas OpenAI como
  `data: {"type":"delta"|"done"|"error",…}`; cerrar la conexión aborta el upstream.
- **Sugerencias**: `cuts`, `clips`, `hook`, `translation` y `overlays`; se guardan
  `proposed` sin tocar la EDL. `apply` para `cuts`/`overlays` crea los elementos en
  bloque con una sola versión (`addSuggestedCuts`/`addSuggestedOverlays`); el resto se
  marca `applied`/`rejected`. Transcripciones largas se trocean por
  `chunkTranscriptForTokenBudget()` (máx. 10 fragmentos) y se combinan.

## Pipeline de F7

```
Composición Remotion:
  base (SegmentPlayer con fade) → OverlayLayer → BrandingLayer (marca, barra, gancho) → subtítulos (word/pop/bounce/karaoke)
  audio FFmpeg: afade in/out por tramo cuando transition=fade

Automatizaciones:
  POST /api/projects/:id/automation/run ──▶ job auto_edit
       ├─ analyzeSilences() (volumedetect → silencedetect → silences) ──▶ applySilence (versión)
       ├─ removeFillers() si hay transcripción (versión)
       ├─ subtitlesEnabled = true
       └─ exportAfter → ExportsService.createQueued() → job export_video (lo arranca JobRunner al hacer settle)

  ${DATA_DIR}/watch/ ──poll 5 s + estabilidad──▶ WatchService.scanOnce()
       VideoService.ingest() (copia + SHA-256 + original 0444) ──▶ prepare_video + proyecto opcional
       watch_imports (ingested/duplicate/error) evita reprocesar; el fichero de watch no se toca
```

- **Composición avanzada**: `AdvancedOutputSettings` por proyecto (transición `none|fade`,
  marca de agua de la biblioteca, barra de progreso y tarjeta de gancho). Se convierte en
  `RenderAdvanced` en `buildExportProps`; el export guarda `advanced` y
  `watermarkMediaPath` en `params_json` (compatible con params antiguos por defaults).
  Un medio usado como marca de agua no se puede borrar (409).
- **Transición fade**: sin solapar segmentos ni cambiar la duración; opacidad a negro en
  los bordes del segmento y `afade` acotado a la mitad del tramo en la voz.
- **Subtítulos avanzados**: animaciones `pop`, `bounce` y `karaoke` además de
  `word`/`phrase`/`none`; mismo `CaptionOverlay` en Player y render.
- **Autoedición**: job `auto_edit` pausable y sin carril; analiza silencios con
  `analyzeSilences()` (compartida con `detect_silence`), aplica cortes de silencio y
  muletillas con versiones `automatización: …`, activa subtítulos y opcionalmente
  encola un export. Cancelar durante el FFmpeg no muta el proyecto; sin cambios no crea
  versiones vacías. `422` al encolar si se piden subtítulos sin transcripción.
- **Carpeta vigilada**: desactivada por defecto; al activarla en `#/automations` un
  intervalo de 5 s (unref) escanea `DATA_DIR/watch`, exige dos pasadas estables e
  ingiere por copia; registra cada intento en `watch_imports` para no repetir; un
  duplicado por SHA-256 queda como `duplicate`; los errores se registran sin romper el
  watcher. Nunca mueve ni borra ficheros de `watch/`.

## API y eventos

| Ruta | Uso |
|---|---|
| `GET /api/health` | contrato compartido con la UI; comprueba BD, FFmpeg, datos y whisper |
| `GET /api/hardware` | último sondeo, carriles y ocupación en vivo |
| `POST /api/hardware/probe` | lanza un sondeo real (202; el resultado llega por WS) |
| `PATCH /api/hardware/lanes` | concurrencia y habilitado por carril |
| `GET /api/videos` · `GET /api/videos/:id` | biblioteca paginada con derivados |
| `POST /api/videos` | subida multipart en streaming; 409 si el SHA-256 ya existe |
| `DELETE /api/videos/:id` | quita de la biblioteca; el original solo se borra con `purgeOriginal` |
| `POST /api/videos/:id/prepare` | encola proxy + miniatura + waveform |
| `GET /api/jobs` · `GET /api/jobs/:id` | cola con estado, carril y progreso |
| `POST /api/jobs/:id/cancel` | `cancelling` si corre, `cancelled` si aún estaba en cola |
| `POST /api/jobs/:id/pause` · `/resume` | congela o reanuda el grupo de procesos; 409 fuera de estado |
| `GET /api/projects` · `POST /api/projects` | lista con duración resultante; 409 si el vídeo ya tiene proyecto |
| `GET/PATCH/DELETE /api/projects/:id` | detalle con cortes y timeline, renombrar, borrar (el vídeo sigue) |
| `POST /api/projects/:id/cuts` · `PATCH/DELETE .../cuts/:cutId` | alta, edición y borrado de cortes |
| `POST /api/projects/:id/cuts/bulk` | activar/desactivar en bloque |
| `POST /api/projects/:id/silences/detect` | encola `detect_silence` con preset; 202 |
| `GET /api/projects/:id/silences` | últimas detecciones con rangos y nivel medio |
| `POST /api/projects/:id/silences/:detectionId/apply` | convierte los rangos elegidos en cortes |
| `GET /api/projects/:id/versions` · `POST .../versions/:versionId/restore` | historial y restauración |
| `POST /api/videos/:id/transcribe` | encola `transcribe` (202); 409 si ya hay una en curso |
| `GET /api/videos/:id/transcript` · `PATCH .../transcript` · `DELETE .../transcript` | transcripción con palabras y frases; `PATCH` corrige textos por `idx` conservando tiempos; borrar no toca cortes |
| `POST /api/projects/:id/cuts/from-text` | selección inclusiva de palabras → corte `text_selection` |
| `POST /api/projects/:id/cuts/from-fillers` | muletillas (todas o `wordIndexes`) → cortes `filler` agrupados |
| `GET/PUT /api/projects/:id/output` | ajustes de salida: subtítulos y audio |
| `GET/POST /api/subtitle-styles` · `DELETE .../:id` | estilos de subtítulos guardados |
| `POST/DELETE /api/projects/:id/audio/music` | subir / quitar música del proyecto |
| `POST /api/projects/:id/exports` | encola `export_video` (202); 409 en curso, 422 sin tramos/transcripción |
| `GET /api/projects/:id/exports` · `GET/DELETE /api/exports/:id` | historial, detalle y borrado (fichero incluido) |
| `GET /exports/*` · `GET /original/*` | MP4 finales y originales en solo lectura (local) |
| `GET/POST /api/media` · `GET/DELETE /api/media/:id` | biblioteca de imágenes/clips (409 duplicado o en uso) |
| `GET /library/*` | medios de la biblioteca en solo lectura con `Range` |
| `GET/POST /api/projects/:id/overlays` | lista con ventana/estado; alta (imagen, vídeo o anotación) |
| `PATCH/DELETE /api/projects/:id/overlays/:overlayId` | editar, reanclar o borrar; versiona cortes + overlays |
| `POST /api/recordings` · `POST .../:id/chunks` · `POST .../:id/finish` · `DELETE .../:id` | sesión de grabación por chunks, cierre (vídeo+marcadores+proyecto+prepare) y descarte |
| `GET/POST /api/videos/:id/markers` · `PATCH/DELETE /api/markers/:id` | marcadores del vídeo |
| `POST /api/projects/:id/markers/:markerId/cut` | convierte un retake en corte versionado |
| `GET/POST /api/scripts` · `PATCH/DELETE /api/scripts/:id` | guiones del teleprompter |
| `GET/POST /api/ai/providers` · `PATCH/DELETE /api/ai/providers/:id` | proveedores IA (clave cifrada, nunca devuelta) |
| `POST /api/ai/providers/:id/test` · `GET .../models` | prueba de conexión (latencia, modelos, chat mínimo) y listado de modelos |
| `POST /api/ai/providers/:id/chat/stream` | SSE cancelable (`delta`/`done`/`error`); 428 si Internet sin confirmar |
| `GET/POST /api/projects/:id/suggestions` | historial / generar propuesta (no aplica nada) |
| `POST .../suggestions/:id/apply` · `reject` · `DELETE .../:id` | aplicar (cuts/overlays), descartar o borrar del historial |
| `GET/PUT /api/projects/:id/automation` | receta de autoedición (silencios, muletillas, subtítulos, export) |
| `POST /api/projects/:id/automation/run` | encola `auto_edit` (202); 422 si subtítulos sin transcripción |
| `GET/PUT /api/watch` · `GET /api/watch/imports` | carpeta vigilada: ajustes + estado/historial de importaciones |
| `GET /media/*` | proxies y miniaturas en solo lectura, con `Range` para el `<video>` |
| `GET /api/events/sse` | streaming de IA (F6), con heartbeat cada 15 s |
| `WS /ws` | eventos `{ topic, type, payload, ts }` para jobs y proyectos |

El frontend usa Refine v5 con un `dataProvider` REST y TanStack Query v5. No hay axios,
SWR ni fetch suelto en componentes.

## Decisiones que afectan al diseño

- **Cortes de primera clase**: activar/desactivar es un `UPDATE` booleano; nunca se
  reescriben segmentos.
- **Todo en source time**: el tiempo de salida se calcula y se usa solo para pintar.
- **Jobs en SQLite**: progreso real con `-progress pipe:1`; pausa/cancelación por grupo
  de procesos y estado `interrupted` al reiniciar. La transcripción es la excepción a
  la pausa: es un flujo HTTP cancelable, no un proceso congelable.
- **Carriles**: NVENC 2 · QSV 1 · VAAPI 1 · CPU 1. Los exports finales prefieren NVENC.
- **IA local primero**: proveedores OpenAI-compatible, claves cifradas y aprobación
  humana obligatoria para aplicar sugerencias.

## Dónde está cada cosa

| Necesitas… | Mira en… |
|---|---|
| reglas y comandos | `AGENTS.md` |
| EDL y timeline | `packages/shared/src/edl/timeline.ts` |
| muletillas, frases y selección de texto | `packages/shared/src/transcript/` |
| cliente NDJSON y job de transcripción | `apps/server/src/services/whisper-client.ts`, `transcribe.ts` |
| subtítulos y props de export | `packages/shared/src/subtitles/`, `export/props.ts` |
| cadena de audio y job de export | `apps/server/src/services/audio-chain.ts`, `exports.ts`, `render-worker-client.ts` |
| composición, preview y render-worker | `packages/remotion/src/` |
| biblioteca de medios y ficheros | `apps/server/src/services/media.ts`, `media/library/` |
| overlays, anclas y huérfanos | `packages/shared/src/overlays/resolve.ts`, `apps/server/src/services/projects.ts` |
| capas de overlay/anotación | `packages/remotion/src/OverlayLayer.tsx`, `AnnotationLayer.tsx` |
| grabación y marcadores | `apps/server/src/services/recordings.ts`, `markers.ts`, `apps/web/src/pages/record.tsx`, `lib/recorder.ts` |
| teleprompter | `apps/web/src/components/teleprompter.tsx`, `apps/server/src/services/scripts.ts` |
| IA: proveedores, cifrado, structured y sugerencias | `apps/server/src/services/ai/`, `packages/shared/src/ai/`, `apps/web/src/pages/ai.tsx`, `components/suggestions-panel.tsx` |
| Composición avanzada y autoedición | `packages/remotion/src/BrandingLayer.tsx`, `SegmentPlayer.tsx`, `apps/server/src/services/automation.ts` |
| Carpeta vigilada | `apps/server/src/services/watch.ts`, `apps/web/src/pages/automations.tsx` |
| API y eventos | `apps/server/src/app.ts`, `routes/`, `ws/` |
| panel | `apps/web/src/pages/`, `components/ui/` |
| composición 9:16 | `packages/remotion/src/` |
| worker de transcripción | `services/whisper/` |
| Docker y GPU | `docker/`, `compose.yaml`, `scripts/gpu-probe.sh` |
| agentes y skills | `.agents/`, `scripts/agents-sync.ts`, `docs/agents.md` |