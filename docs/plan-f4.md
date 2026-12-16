# Plan F4 — audio, subtítulos y export

> Documento de trabajo. Se actualiza al cerrar la fase y se resume en `docs/architecture.md`.
> **Estado: implementado y verificado** (ver «Resultado» al final). DeepFilterNet quedó
> fuera por decisión aprobada; el denoise usa `afftdn`.

## Alcance

1. **Composición real de Remotion** (`VerticalMonologue`): los segmentos conservados de la
   EDL y los subtítulos animados (palabra/frase) sobre 1080×1920 a 30 fps, con
   previsualización en el editor usando `@remotion/player` y las mismas props que el render.
2. **Subtítulos**: estilos guardables (presets + estilos propios), generación de cues en
   tiempo de salida a partir de las palabras de la transcripción y la timeline, sin
   palabras de tramos cortados.
3. **Audio**: ajustes por proyecto (denoise, EQ/compresor, normalización a −14 LUFS en dos
   pasadas, música opcional con ducking) aplicados durante el export. El original nunca se
   modifica.
4. **Export final**: job de la cola común que renderiza el vídeo con Remotion, mezcla el
   audio con FFmpeg y codifica la salida con el carril del planificador (**NVENC**
   preferido), `h264` + `aac`, `faststart`, en `exports/<exportId>.mp4`, con progreso,
   pausa, cancelación e historial.

Fuera de F4: overlays, imágenes/clips extra, layouts y anotaciones (F4b), grabación y
teleprompter (F5), proveedores de IA (F6), Remotion avanzado (F7), traducción.
Los subtítulos se generan a partir de la transcripción existente; editar texto a mano no
entra en F4 (se puede re-transcribir o editar los cortes).

## Decisiones que conviene discutir antes de escribir código

1. **Doble etapa: Remotion (vídeo) → FFmpeg (audio + encode final con NVENC).**
   Remotion renderizan la composición a un intermedio sin audio (`prores` HQ en
   `temp/exports/<id>/video.mov`, se borra al terminar). FFmpeg construye el audio según
   la EDL y hace el encode final con el carril elegido por `planEncoder`
   (`nvenc → qsv → vaapi → cpu`). Así se cumple «NVENC para exports finales» sin perder la
   paridad preview↔render de la skill `remotion-composition`. El coste es un transcode
   extra y disco temporal (unos cientos de MB por minuto, efímero). Alternativa: dejar que
   Remotion codifique H.264 directamente (más simple, sin NVENC); no recomendado.
2. **Render como proceso hijo controlable.** El job `export_video` lanza un proceso Node
   (`render-worker`) que ejecuta `bundle()`/`selectComposition()`/`renderMedia()` y escribe
   líneas NDJSON de progreso por stdout (`{"type":"progress","progress":0-100}`). El
   servidor lo mata con señales al grupo, igual que FFmpeg, así que pausa (`SIGSTOP`) y
   cancelación funcionan en la etapa Remotion; en la etapa FFmpeg se usa `FfmpegRunner`.
   Pausar durante el render congela Chrome y Node; al reanudar continúa.
3. **Subtítulos en tiempo de salida.** `buildCaptionCues(words, timeline, style)` (nueva
   función pura en `packages/shared`) recorta cada palabra a los tramos conservados,
   descarta lo que cae entero en un corte y mapea `source time → output time`. Después
   agrupa en cues por frase y por los límites del estilo (`maxWordsPerLine`,
   `maxChars`, pausas). La misma función alimenta la preview y el render.
   Estilo por defecto **apagado** (los subtítulos se activan a conciencia); si al exportar
   con subtítulos no hay transcripción o tiene 0 palabras → `422` claro antes de encolar.
4. **Catálogo de fuentes acotado.** Solo fuentes instaladas en la imagen: `Inter` (añadir
   `fonts-inter` al Dockerfile si está en apt; si no, `Liberation Sans`), `Liberation Sans`
   y `DejaVu Sans`. El estilo guarda el nombre; la UI muestra solo esa lista. Nada de
   descargar fuentes en tiempo de render.
5. **Audio en F4: FFmpeg puro, sin DeepFilterNet todavía.** Cadena:
   `atrim` por segmento conservado + `concat` → `highpass=f=80` + `equalizer` +
   `acompressor` → [denoise opcional `afftdn=nf=-25`] → [música con `volume` y
   `sidechaincompress` usando la voz como sidechain] → `loudnorm=I=-14:TP=-1.5:LRA=11`
   en dos pasadas (medir con `print_format=json` y aplicar `measured_*`) → AAC 192k 48 kHz.
   DeepFilterNet implica un servicio Python/PyTorch aparte (~2–3 GB) y choca con la VRAM
   de 4 GB; propongo dejarlo para una fase posterior y validar el denoise con `afftdn`.
   **Decisión abierta** (ver pregunta al final).
6. **Música opcional como fichero del proyecto.** Subida multipart
   `POST /api/projects/:id/audio/music` (formatos de audio comunes, validada con ffprobe,
   guardada en `media/music/<projectId>/<uuid>.<ext>`, nunca un original de vídeo) y
   `DELETE`. Ajustes: `musicVolumeDb` (−18 dB por defecto), `ducking` (true), `loop`
   (true; se recorta a la duración de salida). La música se añade solo si el proyecto
   tiene una subida.
7. **Vídeo sin pista de audio.** Se exporta sin pista de audio y se omiten los ajustes de
   audio; el job no falla. Si hay música seleccionada, se usa la música como única pista.
8. **Una sola exportación activa por proyecto** (`409` si ya hay una en curso). El export
   guarda un snapshot de timeline, subtítulos y audio en `params_json` para que el
   historial explique exactamente qué se renderizó. El job usa un carril del planificador
   desde el inicio (`planStart` con `kind: 'export'`).
9. **Historial y ficheros.** Los exports terminados quedan en
   `exports/<exportId>.mp4` y se pueden descargar/abrir desde la UI; borrar un export
   elimina su fichero (acción explícita). El fichero temporal de `temp/exports/<id>` se
   borra siempre al terminar, fallar o cancelar. `make clean-temp` limpia además carpetas
   huérfanas de exports que no estén en curso.

## Esquema de base de datos (migración `0004_output_exports.sql`)

```sql
-- Estilos propios guardados; los presets base viven en shared.
CREATE TABLE subtitle_styles (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  style_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Ajustes de salida por proyecto (1:1). Sin fila = valores por defecto.
CREATE TABLE project_output_settings (
  project_id        TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  subtitles_enabled INTEGER NOT NULL DEFAULT 0,
  subtitle_style_json TEXT NOT NULL,
  audio_json        TEXT NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE exports (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  job_id      TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  status      TEXT NOT NULL CHECK (status IN
                ('queued', 'running', 'paused', 'done', 'error', 'cancelled', 'interrupted')),
  progress    REAL NOT NULL DEFAULT 0,
  stage       TEXT,
  encoder     TEXT,             -- h264_nvenc, h264_vaapi, libx264…
  lane        TEXT,
  file_path   TEXT,             -- exports/<id>.mp4
  size_bytes  INTEGER,
  duration_ms INTEGER,
  params_json TEXT NOT NULL,    -- snapshot: timeline, subtítulos, audio, formato
  error       TEXT,
  created_at  INTEGER NOT NULL,
  started_at  INTEGER,
  finished_at INTEGER
);

CREATE INDEX exports_project ON exports(project_id, created_at DESC);
```

La música subida vive en `media/music/<projectId>/` y su ruta relativa, volumen y flags
van dentro de `audio_json`. Al arrancar, los exports en `queued/running/paused` que no
tengan job vivo pasan a `interrupted` igual que los jobs.

## Aritmética y contratos en `packages/shared`

- `schemas/subtitles.ts`: `SubtitleStyleSchema` (fontFamily, fontSize, fontWeight,
  color, highlightColor, outlineColor, outlineWidth, backgroundColor, backgroundOpacity,
  position `'top'|'center'|'bottom'`, marginV, maxWordsPerLine, maxChars, animation
  `'word'|'phrase'|'none'`, uppercase) y `SUBTITLE_PRESETS` (`clasico`, `caja`, `impacto`).
- `subtitles/captions.ts`:
  - `mapWordsToOutput(words, timeline)` → palabras con rango en tiempo de salida
    (recorte en los bordes de segmento; fuera si no queda solape).
  - `buildCaptionCues(words, timeline, style)` → cues `{startMs, endMs, words:[{text,
    startMs, endMs}]}`; corta por frase, pausa y límites de palabras/caracteres.
  - `subtitleStyleSchema` con validación de valores (tamaños, colores `#rrggbb`).
- `audio/settings.ts`: `DEFAULT_AUDIO_SETTINGS` (`{ denoise:false, eqCompressor:true,
  normalize:true, music:null, musicVolumeDb:-18, ducking:true, loop:true }`) y
  `AudioSettingsSchema`.
- `audio/loudnorm.ts`: `parseLoudnormJson(stderr)` → `{ input_i, input_tp, input_lra,
  input_thresh, target_offset }` (zod/JSON tolerante) para la segunda pasada y para las
  pruebas de QA.
- `export/props.ts`: `buildExportProps({ timeline, videoUrl, captions, style, subtitlesEnabled })`
  → props deterministas para Remotion (segmentos en frames a 30 fps + cues + estilo), usado
  por preview y por el `render-worker`.
- `schemas/exports.ts`: `ExportSchema`, `CreateExportBodySchema` (`{ format?: 'h264' }`),
  `ExportListSchema`, `ExportSettingsSchema` (subtítulos + audio), `SubtitleStyleRecordSchema`.

## Composición Remotion y preview

- `packages/remotion`:
  - `VideoComposition.tsx` real: por cada segmento, `<Sequence from={outputFromFrame}>`
    con `<OffthreadVideo muted src={segment.videoUrl} startFrom={sourceInFrame}
    endAt={sourceOutFrame} />`; capa de subtítulos con componente compartido
    `CaptionOverlay` que resalta la palabra activa según `useCurrentFrame()/fps`; fondo
    configurable para huecos/cortos.
  - `Root.tsx`: `calculateMetadata` deriva duración del número de frames de los segmentos
    (nunca hardcodeada).
  - `MonologuePlayer.tsx`: wrapper cliente de `@remotion/player` reutilizado por la web.
  - `render-worker.ts` (compilado a `dist/render-worker.js`): recibe props por JSON,
    hace `bundle()` una vez, `selectComposition()`, `renderMedia()` con `codec: 'prores'`,
    `proResProfile: 'hq'`, `muted: true`, `onProgress` → NDJSON por stdout; soporta
    cancelación por señal y cierre limpio.
  - `package.json`: añade `@remotion/bundler`, build a `dist/` con tsc; `apps/web` y
    `apps/server` pasan a depender de `@videostudio/remotion` (workspace).
- Docker (`docker/app.Dockerfile`): `pnpm --filter @videostudio/remotion build` en build;
  `pnpm deploy --prod` incluye shared/remotion/server; en runtime se instala/descarga
  **Chrome Headless Shell** de Remotion en `/opt/remotion/browsers` (con `PLAYWRIGHT_BROWSERS_PATH`)
  durante la build y se verifica con un render smoke de 1 frame; `fonts-inter` si está
  disponible. `HOME=/tmp` ya existe.
- Web: el editor cambia el reproductor a `@remotion/player` (fichero `preview-player.tsx`)
  con un selector **Proxy / Vista final**: Proxy = composición con subtítulos apagados o
  el `<video>` actual; Vista final = mismas props que el render (cortes + subtítulos);
  la reproducción usa el proxy 720p escalado por Remotion. El audio de la preview es el
  del proxy sin cadena de audio (documentado en la tarjeta de export).

## Cadena de audio y export (servidor)

- `services/exports.ts`: orquestación del job en etapas:
  1. `preparando` (2 %): valida proyecto, transcripción si hay subtítulos, original/proxy,
     snapshot de params; crea carpeta temporal; inserta/actualiza export.
  2. `render` (2–65 %): proceso hijo `render-worker` con `registerProcess` (pausa/cancel)
     → `temp/exports/<id>/video.mov`; progreso mapeado del NDJSON.
  3. `audio` (65–85 %): si hay audio o música, varias pasadas con `FfmpegRunner` (medir
     loudnorm y aplicar); genera `temp/exports/<id>/audio.m4a`; si no hay audio, se salta.
  4. `encode` (85–99 %): FFmpeg muxea `video.mov` + `audio.m4a` con `globalArgs`/
     `videoArgs` de `PlanDecision` (calidad export `-cq 23`/`-crf 20`), `-r 30 -pix_fmt
     yuv420p -movflags +faststart -c:a aac -b:a 192k -ar 48000`; escribe primero a
     `exports/<id>.part.mp4` y renombra a `exports/<id>.mp4`; `ffprobe` mide duración,
     tamaño y códec.
  5. `limpieza`: borra `temp/exports/<id>` siempre; actualiza `exports` a `done`/`error`/
     `cancelled`; `logger` con exportId, encoder y duración (sin contenido).
- `services/audio-chain.ts`: funciones puras que construyen argumentos FFmpeg
  (`buildAudioFilterGraph`, `buildLoudnormPass2Args`, ...) y parseo de la salida; las
  pruebas unitarias las cubren sin FFmpeg. `parseLoudnorm` se reutiliza en QA.
- `db/exports.ts`, `db/subtitle-styles.ts`, `db/output-settings.ts`.
- `services/projects.ts`: `outputSettings(projectId)` / `updateOutputSettings(...)`
  (upsert; no crea versión EDL porque no toca cortes), validación de estilo/audio.
- `routes/projects.ts`, `routes/exports.ts`, `routes/videos.ts` para música; `app.ts`:
  registra handler `export_video`, `planStart` con `kind:'export'` y `pausable` por
  defecto; `GET /exports/*` estático de solo lectura y/o `GET /api/exports/:id/file`.
- `jobs.ts` queda igual (ya soporta `pausable`, `registerProcess`, `releaseLane`).
  Export reserva carril: si `planStart` devuelve `lanes-busy` el job espera en `queued`.

## API

| Método y ruta | Uso |
|---|---|
| `GET /api/projects/:id/output` | ajustes de salida (subtítulos + audio) con defaults |
| `PUT /api/projects/:id/output` | guarda `{ subtitlesEnabled, subtitleStyle, audio }` |
| `GET/POST /api/subtitle-styles` · `DELETE /api/subtitle-styles/:id` | estilos guardados |
| `POST /api/projects/:id/audio/music` | sube música (multipart, validada con ffprobe) |
| `DELETE /api/projects/:id/audio/music` | quita la música del proyecto |
| `POST /api/projects/:id/exports` | valida y encola `export_video` → 202 `{ exportId, jobId }`; 409 si hay uno en curso; 422 sin transcripción si subtítulos activos |
| `GET /api/projects/:id/exports` | historial de exports del proyecto |
| `GET /api/exports/:id` · `DELETE /api/exports/:id` | detalle / borrar fila y fichero (explícito) |
| `GET /exports/<file>` | fichero final en solo lectura, con `Range` para `<video>` |

Los controles de pausa/cancelación siguen siendo los de `/api/jobs/:id/{pause,resume,cancel}`.

## UI

- **Tarjeta Exportar** en el editor:
  - Subtítulos: interruptor, preset (Clásico/Caja/Impacto), tamaño/color/posición
    resumidos con vista previa en el Player; «Guardar estilo» y selector de estilos.
  - Audio: toggles denoise/EQ+compresor/normalizar −14 LUFS; música (subir, volumen,
    ducking), aviso de que se aplica al export.
  - Botón **Exportar vídeo**; barra de progreso con etapa (`render`, `audio`, `encode`),
    carril/códec, pausa/reanudar/cancelar; historial con duración, tamaño, códec y enlace
    para abrir/descargar y borrar.
  - Errores legibles (sin transcripción, sin audio, sin carril, fallo de Remotion) sin
    tocar el estado previo.
- Componente nuevo `apps/web/src/components/export-panel.tsx` y
  `preview-player.tsx`; `apps/web/src/lib/api.ts` ampliado. Sin dependencias de UI nuevas
  salvo `@videostudio/remotion` (workspace) y las que ya trae Remotion.
- Estado de la API caída sigue siendo legible (tarjeta con error; el resto del editor
  funciona).

## Ficheros

```
apps/server/drizzle/0004_output_exports.sql
apps/server/src/db/{exports,output-settings,subtitle-styles}.ts
apps/server/src/services/{exports,audio-chain,render-worker-client}.ts
apps/server/src/routes/{exports,subtitles}.ts + cambios en projects/videos.ts
apps/web/src/components/{export-panel,preview-player}.tsx
apps/web/src/pages/project-editor.tsx
packages/shared/src/schemas/{subtitles,exports}.ts
packages/shared/src/subtitles/captions.ts
packages/shared/src/audio/{settings,loudnorm}.ts
packages/shared/src/export/props.ts
packages/shared/test/{captions,audio,exports}.test.ts
packages/remotion/src/{VideoComposition,Root,MonologuePlayer,CaptionOverlay,render-worker}.tsx/.ts
packages/remotion/package.json, tsconfig.json (build a dist)
docker/app.Dockerfile (build remotion, Chrome headless, fuentes)
apps/server/src/cli/clean.ts (temp de exports huérfanos)
Makefile (si hace falta un `make render-smoke` o target de test de Remotion)
docs/{architecture,plan-f4,troubleshooting,skills}.md, AGENTS.md, README.md
```

## Pruebas

- **Unitarias (toolbox, sin GPU ni Chrome)**
  - `mapWordsToOutput`: palabras enteras en tramo conservado, palabra partida por corte,
    palabra en tramo eliminado, varios segmentos y remapeo de tiempos.
  - `buildCaptionCues`: frases, pausas, `maxWordsPerLine`, `maxChars`, estilos
    (`word`/`phrase`/`none`), lista vacía.
  - `parseLoudnormJson`: JSON real de FFmpeg, valores negativos, salida incompleta/ruido.
  - `buildExportProps`: frames a 30 fps, duración total = `deriveTimeline.outputDurationMs`
    ± 1 frame, subtítulos desactivados.
  - `buildAudioFilterGraph` / args de música y ducking; validación de `SubtitleStyleSchema`
    y `AudioSettingsSchema`.
  - `ExportService` con `FfmpegRunner`/cliente de render falsos: snapshot, 422 sin
    transcripción, 409 con export en curso, cancelación y limpieza de temporales.
  - Planificador aplicado al export: prefiere `nvenc`, cae a `vaapi/cpu` y respeta
    `lanes-busy`.
- **Remotion/worker (imagen)**
  - `make test-whisper` ya existe; para Remotion, un target que ejecute el
    `render-worker` sobre el fixture de 3–5 s con subtítulos y compruebe `ffprobe`
    (1080×1920, 30 fps, duración ±1 frame) y que no hay procesos huérfanos.
- **Integración real (GPU, datos locales)**
  - Export de un monólogo sintético con dos cortes y subtítulos: `ffprobe` 1080×1920
    30 fps, h264/aac, `faststart`; duración = `timeline.outputDurationMs` ±1 frame;
    `loudnorm=print_format=json` sobre la salida → **−14 LUFS ±1**; extraer 2 fotogramas
    y ver la palabra resaltada en su ventana; carril usado (`nvenc`) visible en el job.
  - Pausa real durante `render` (progreso congelado 3 s) y durante `encode`; reanudar
    hasta `done`; cancelar → `cancelled` sin `.part` ni temporales.
  - Música: export con música y ducking; comparar loudness del habla con/sin música.
  - Vídeo sin audio → export sin pista de audio; subtítulos activos sin transcripción →
    422.
  - Borrar export → fichero eliminado y fila fuera; exportar de nuevo no sobrescribe
    otros exports.
- **Manual**: `make dev`, activar subtítulos, editar estilo y ver la vista final en el
  Player; exportar, reproducir el MP4 resultante y recargar para ver el historial.

## Riesgos

1. **Chrome headless en Docker**: hay que fijar bien `PLAYWRIGHT_BROWSERS_PATH` y
   `REMOTION_BROWSER`/cache para que el usuario PUID pueda ejecutarlo; se valida con un
   smoke render en build y en la verificación real. `shm_size: 1gb` ya está en compose.
2. **ProRes intermedio**: ocupa disco temporal (se borra siempre) y añade tiempo de
   encode; si molesta, se puede cambiar a `h264` casi sin pérdida o mover el intermedio
   a `/tmp` del contenedor. Se medirá en la verificación.
3. **Pausa del proceso Remotion**: Chrome y Node deben ir en el mismo grupo de procesos
   (`detached: true`) y `SIGTERM` debe propagarse a los hijos; se probará con un render
   largo. Si Remotion no tolera pausa, el fallback es marcar el export no pausable (como
   transcripción) y ofrecer cancelar.
4. **`loudnorm` en dos pasadas**: necesita medir el audio ya cortado y mezclado; si la
   primera pasada falla (silencio total), se omite la normalización y se documenta.
5. **Preview y render**: cualquier estilo debe vivir en el componente compartido; el
   Player y `renderMedia` consumen las mismas props de `buildExportProps()`.
6. **VRAM 4 GB**: Remotion usa Chrome (no VRAM de encoder) y el encode final usa NVENC;
   la transcripción y el export deben serializarse/compartir carril según el planificador.
7. **Tamaño de la imagen app**: añadir Chrome Headless Shell + remotion/bundler aumenta la
   imagen; se documenta y se evita duplicar en `dev` si es posible.

## Pregunta abierta (DeepFilterNet)

Se propone implementar la cadena de audio de F4 con FFmpeg (`afftdn` como denoise
opcional) y dejar DeepFilterNet para una fase posterior, porque añade un servicio
Python/PyTorch de varios GB y compite por VRAM/recursos con Whisper en una GPU de 4 GB.
La alternativa es incluirlo ya en F4 como servicio aparte (imagen propia, CPU) y usarlo
cuando `denoise` esté activo.

---

## Resultado (cerrado)

Implementado y verificado con la imagen real (`videostudio/app:dev`, Chrome Headless
Shell 158, RTX 500 Ada):

- **Composición y render**: `VerticalMonologue` renderiza los segmentos conservados con
  `OffthreadVideo` y subtítulos animados (palabra activa resaltada). El render-worker
  (proceso hijo en su propio grupo) bundlea y renderiza a ProRes HQ temporal; la preview
  usa `@remotion/player` con las mismas props de `buildExportProps()`.
- **Export real** (habla sintética de 17 s, corte por texto 3480–7100 ms, salida
  `13380 ms`, subtítulos activos, denoise + EQ/compresor + loudnorm, música de 8 s en
  bucle con ducking):
  - Duración **13 366,7 ms** (13,3 ms de diferencia, 0,4 frame); 647 255 bytes.
  - `ffprobe`: **1080×1920**, **30 fps**, `h264` yuv420p, `aac` 48 kHz estéreo.
  - **faststart**: `moov` en el byte 36 antes de `mdat` (16 167).
  - **Loudness**: `input_i = -14,32 LUFS` (objetivo −14 ±1), true peak −1,31 dB.
  - Carril **`nvenc`** (`h264_nvenc`); render ~38 s con `concurrency=2`, audio +
    encode ~1,7 s. Temporales `temp/exports/<id>` borrados al terminar.
  - Fotogramas extraídos a 1,5 s, 5,2 s y 9,5 s: subtítulos visibles, palabra activa en
    amarillo y texto del tramo cortado ausente (a los 5,2 s aparece ya «el audio en el»).
- **Pausa/reanudación**: export pausado al 12,7 %, progreso idéntico tras 3 s, reanudado
  hasta `done` 100 %. **Cancelación** al 6,3 % → `cancelled`, sin `.part` ni
  temporales; el historial conserva los dos exports buenos y el cancelado.
- **Validación temprana**: subtítulos activos sin transcripción → **422** claro.
- **UI**: editor con selector Proxy / Vista final, tarjeta de subtítulos y audio, presets
  y estilos guardables, música con volumen/ducking, progreso con pausa/cancelar e
  historial con enlace al MP4; captura revisada con Chrome headless.
- **Bug previo corregido**: `clean.ts` consultaba `videos.proxy_path` (columna de F1 que
  desapareció al pasar los derivados a `video_derivatives`). Ahora limpia temporales
  antiguos, export temps huérfanos, directorios de proxies sin vídeo y filas de proxy cuyo
  fichero falta.

**Tests**: 112 en TypeScript (45 shared + 67 server; 25 nuevos de subtítulos, audio,
contratos, planificador/export y handler) + 12 en pytest (`make test-whisper`).
`make typecheck` y `make test` en verde.

**Decisiones finales**: intermedio ProRes efímero + encode final por el carril del
planificador; render-worker hijo para pausa/cancelación real; subtítulos en tiempo de
salida con la misma función para preview y render; audio solo en el export (la preview
suena con el proxy); música opcional por proyecto; sin pista de audio se exporta vídeo
solo; un export activo por proyecto. DeepFilterNet queda para más adelante (decisión
aprobada); `afftdn` cubre el denoise en F4. Los datos sintéticos de la verificación se
borraron; la biblioteca queda como estaba (`mono.mp4`).
