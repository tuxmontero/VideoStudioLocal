# Plan F5 — grabación, teleprompter y marcadores

> Documento de trabajo. Se actualiza al cerrar la fase y se resume en `docs/architecture.md`.
> **Estado: implementado y verificado** (ver «Resultado» al final). Decisión aprobada:
> marcadores en vivo en Grabación (sin botón de marcadores durante reproducción en F5).

## Alcance

1. **Página Grabación** (`#/record`, entrada «Grabar» en la nav): permisos de cámara y
   micrófono con `getUserMedia`, selector de dispositivos, vista previa vertical 1080×1920
   a 30 fps y grabación en el navegador con `MediaRecorder`.
2. **Subida en streaming por trozos**: el navegador envía chunks de ~2 s a una sesión de
   grabación del servidor que los va escribiendo a `temp/recordings/<id>.part`; al terminar
   se valida con ffprobe, se guarda como vídeo original (inmutable, `0444`), se crean los
   marcadores y, opcionalmente, el proyecto + job de preparación (proxy/miniatura/waveform).
3. **Teleprompter**: texto guionizado con scroll automático, guía de lectura, tamaño de
   letra, velocidad, espejo, cuenta atrás 3-2-1 y atajos de teclado; guiones guardados en
   SQLite (`teleprompter_scripts`).
4. **Marcadores en vivo**: `M` inicia/cierra una toma falsa (`retake` con rango);
   `N` añade una nota puntual (`note`). Quedan asociados al vídeo en source time y se ven
   en el editor (pines en la timeline) con acción para convertir un `retake` en corte
   `reason: 'retake'` versionado como cualquier otro cambio de EDL.

Fuera de F5: sugerencias con IA (F6), edición de guiones con IA, grabación de pantalla,
multicámara, pausa/reanudación de la grabación (ver decisión 2), streaming directo a
OBS/RTMP.

## Decisiones que conviene discutir antes de escribir código

1. **Normalización a 1080×1920 en el navegador con canvas.** `getUserMedia` pide ideal
   1080×1920@30; si la cámara entrega otra orientación (habitual 16:9), se dibuja con
   recorte `cover` sobre un `<canvas>` 1080×1920 a 30 fps y se graba
   `canvas.captureStream(30)` + la pista de audio del micro (`new MediaStream`). Así el
   original ya es 9:16 aunque la webcam sea apaisada y el pipeline de proxy/edición no
   tiene que reencuadrar. La vista previa es el propio canvas; el toggle «Espejo» se
   aplica al canvas (lo que ves es lo que se graba; por defecto apagado).
2. **Sin pausa en F5.** Grabar o descartar; si sale mal, se sigue grabando y se marca el
   tramo con `M` para cortarlo después. Evita la incertidumbre de los timestamps de
   `MediaRecorder.pause()` y mantiene alineados marcadores y duración del fichero.
3. **Chunks por multipart, secuenciales y con reintento manual.** `MediaRecorder` con
   `timeslice = 2000 ms`; cada `ondataavailable` se encola y se envía al servidor en
   orden (`POST /api/recordings/:id/chunks`, campo `file`), esperando la respuesta antes
   del siguiente. Los chunks concatenados forman un WebM válido (MediaRecorder escribe
   cabecera en el primer chunk). Si un chunk falla, la UI lo dice y bloquea «Detener» hasta
   reintentar o descartar; no se finge una grabación correcta.
4. **Formato de grabación: WebM primero.** Se elige el primer `mimeType` soportado de
   `video/webm;codecs=vp9,opus` → `video/webm;codecs=vp8,opus` → `video/webm`. Chrome en
   Linux lo soporta; si el navegador no tiene ninguno, se avisa claro y no se graba (no se
   añade extensión `.mp4` a un contenedor que no lo es). El original se guarda como
   `uploads/<videoId>/original.webm` y el pipeline existente (ffprobe, proxy con FFmpeg)
   ya admite `.webm`.
5. **Sesiones de grabación en memoria + temporal.** `POST /api/recordings` crea
   `temp/recordings/<id>.part` y una entrada en memoria con bytes escritos; no hay tabla de
   sesiones: si el servidor se reinicia a mitad de grabación, la sesión devuelve `404` y
   la UI pide descartar y volver a grabar. Límite total = `MAX_UPLOAD_MB` (8 GB por
   defecto) y 64 MB por chunk; `clean.ts` limpia `temp/recordings/*` con más de 24 h.
6. **`finish` crea vídeo + marcadores + proyecto y encola `prepare_video`.** El cuerpo de
   `finish` es `{ originalName?, markers[], createProject?: true, projectName? }`. El
   servidor valida la extensión, hace ffprobe (vídeo obligatorio; audio opcional), calcula
   SHA-256 (409 si ya existe), mueve a `uploads/`, inserta `videos` y `markers` en una
   transacción, crea el `project` si se pide y encola `prepare_video`; responde
   `{ video, project, markers, jobId }`. El editor/lista pueden abrirse directamente y el
   proxy se genera en segundo plano.
7. **Marcadores con rango o puntuales.** Tabla `markers` ligada al vídeo (source time):
   `kind = 'retake' | 'note' | 'highlight'`, `time_ms` y `end_ms` opcional.
   - `M` durante grabación: primer pulsado abre un `retake` en el tiempo actual; segundo
     lo cierra; si se detiene la grabación con uno abierto, se cierra al final.
   - `N`: añade un `note` puntual en el tiempo actual (sin diálogo; la nota se edita luego).
   - Los marcadores se relativizan al inicio real de `MediaRecorder` (la cuenta atrás
     ocurre antes), así `time_ms` coincide con el fichero grabado.
   - `POST /api/projects/:id/markers/:markerId/cut` convierte un marcador del vídeo del
     proyecto en corte `reason: 'retake'` (rango del marcador, o `sourceInMs/sourceOutMs`
     en el body si se quiere ajustar; si es puntual y no se da rango → `400`). Usa la
     transacción y snapshot normales de la EDL (`payload: { markerId }`).
   - Los marcadores nunca se borran al cortar; borrar un marcador es explícito.
8. **Guiones en SQLite.** Tabla `teleprompter_scripts` (`title`, `body`) con CRUD
   (`/api/scripts`). La página permite pegar un monólogo, guardarlo, recuperarlo y
   borrarlo; los ajustes de visualización (tamaño, velocidad, espejo) se recuerdan en
   `localStorage`. El texto del teleprompter no se envía a ningún modelo (F6 lo hará con
   aprobación).
9. **Contexto seguro.** `getUserMedia` exige `localhost`/`127.0.0.1` o HTTPS. La app ya se
   publica solo en `127.0.0.1:3000` (y `127.0.0.1:5173` en desarrollo); si se abre desde
   otra IP de la LAN por HTTP el navegador denegará la cámara: la UI lo detecta
   (`window.isSecureContext`/`navigator.mediaDevices`) y muestra el mensaje.

## Esquema de base de datos (migración `0006_recording_markers_scripts.sql`)

```sql
CREATE TABLE markers (
  id         TEXT PRIMARY KEY,
  video_id   TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('retake', 'note', 'highlight')),
  time_ms    INTEGER NOT NULL CHECK (time_ms >= 0),
  end_ms     INTEGER,
  note       TEXT,
  created_at INTEGER NOT NULL,
  CHECK (end_ms IS NULL OR end_ms > time_ms)
);

CREATE INDEX markers_video ON markers(video_id, time_ms);

CREATE TABLE teleprompter_scripts (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

Las sesiones de grabación no se persisten en SQLite (solo el `.part` temporal y la entrada
en memoria mientras el proceso vive).

## Aritmética y contratos en `packages/shared`

- `schemas/markers.ts`: `MarkerKindSchema` (`retake|note|highlight`), `MarkerSchema`
  (`id, videoId, kind, timeMs, endMs nullable, note nullable, createdAt`),
  `CreateMarkerBodySchema`, `UpdateMarkerBodySchema`, `MarkerListSchema`,
  `CutFromMarkerBodySchema` (`{ sourceInMs?, sourceOutMs? }` opcional).
- `schemas/recordings.ts`: `CreateRecordingResponseSchema` (`{ id, maxBytes }`),
  `RecordingMarkerInputSchema` (`{ kind, timeMs, endMs?, note? }`),
  `FinishRecordingBodySchema` (`originalName?`, `markers` max 500, `createProject?`,
  `projectName?`), `FinishRecordingResponseSchema` (`video`, `project` nullable,
  `markers`, `jobId` nullable).
- `schemas/scripts.ts`: `ScriptSchema`, `CreateScriptBodySchema` (title 1–120,
  body 1–20000), `UpdateScriptBodySchema`.
- `recording/timeline.ts` (puro): `clampMarkersToDuration(markers, durationMs)` para
  validar/normalizar al finalizar (rechaza o acota tiempos > duración; rango invertido →
  error) y `formatElapsed(ms)` si conviene para la UI (o se queda en web).

## Servidor

- `services/recordings.ts`:
  - `createSession()` → id UUID, ruta `temp/recordings/<id>.part`, registro en memoria.
  - `appendChunk(id, stream)` → valida sesión, escribe en append con contador y límite
    (`MAX_UPLOAD_MB` total, 64 MB por chunk), actualiza bytes; 404 si no existe la sesión,
    413 si se pasa.
  - `finish(id, body)` → valida extensión de vídeo (`MEDIA_EXTENSIONS.video`, por defecto
    `.webm`), ffprobe (duración/dimensiones/códec de vídeo), SHA-256 (409 si duplicado),
    `resolveSafePath`, mueve a `uploads/<videoId>/original.<ext>` + `chmod 0444`, inserta
    vídeo y marcadores (tiempos validados contra la duración) en transacción y devuelve
    `{ video, markers }`; borra la sesión.
  - `cancel(id)` → borra `.part` y la sesión; 404 si no existe.
  - Al arrancar, borra `temp/recordings` antiguo? No: deja que `clean.ts` limpie >24 h; las
    sesiones huérfanas no están en memoria y no se pueden finalizar.
- `services/markers.ts` (o métodos en `ProjectsService` + repo): CRUD de marcadores por
  vídeo, validación de tiempos contra la duración del vídeo, y `addCutFromMarker` en
  `ProjectService` (extiende `addCut` para aceptar `payload`/label; snapshot normal).
- `services/scripts.ts`: CRUD de guiones.
- `db/markers.ts`, `db/scripts.ts`.
- `routes/recordings.ts`, `routes/markers.ts`, `routes/scripts.ts`; cambios en `app.ts`
  (servicios, rutas) y en `routes/projects.ts` (cut desde marcador) o en markers.ts.
- `cli/clean.ts`: limpiar `temp/recordings/<archivo>` con más de 24 h (sin tocar sesiones
  recientes) y mantener el resto.
- El job `prepare_video` existente se encola desde la ruta `finish` (insert + notify).

## API

| Método y ruta | Uso |
|---|---|
| `POST /api/recordings` | crea sesión de grabación → `{ id, maxBytes }` |
| `POST /api/recordings/:id/chunks` | multipart `file` (Blob de ~2 s); appende al `.part`; 404/413 |
| `POST /api/recordings/:id/finish` | cierra sesión, valida, crea vídeo/marcadores/proyecto y encola prepare |
| `DELETE /api/recordings/:id` | descarta la grabación y borra el temporal |
| `GET /api/videos/:id/markers` · `POST /api/videos/:id/markers` | listar / crear marcador (tiempo o rango) |
| `PATCH /api/markers/:id` · `DELETE /api/markers/:id` | editar nota/rango/kind o borrar |
| `POST /api/projects/:id/markers/:markerId/cut` | convierte un `retake` en corte versionado |
| `GET/POST /api/scripts` · `PATCH/DELETE /api/scripts/:id` | guiones del teleprompter |

`POST /api/videos/:id/prepare` no cambia: `finish` inserta el job y devuelve su `jobId`.

## UI

- **Página Grabación** (`apps/web/src/pages/record.tsx`, `#/record`, nav «Grabar»):
  - Cabecera con aviso de privacidad local y estado de permisos.
  - Selectores de cámara y micrófono (`enumerateDevices`), botón **Activar cámara**,
    toggle **Espejo**; `<canvas width=1080 height=1920>` visible en 9:16 con el recorte
    `cover` del vídeo; medidor de nivel de audio (AnalyserNode, sin monitorizar por
    altavoces); mensajes claros para permiso denegado, sin dispositivo, contexto no seguro
    o `MediaRecorder` no soportado.
  - Controles: cuenta atrás 3 s, **Grabar** (rojo, icono REC, cronómetro), **Detener**,
    **Descartar**, botón **M Toma falsa** (abre/cierra rango) y **N Nota**, lista de
    marcadores en vivo; indicador de chunks subidos / pendientes / error con reintento.
  - Al detener: envía último chunk, `finish` y muestra resumen con enlaces a proyecto y
    biblioteca; si `jobId`, barra de progreso del `prepare_video`.
  - **Teleprompter**: panel/overlay a pantalla completa sobre la página; textarea para
    guion, selector de guiones guardados (guardar/borrar), controles de velocidad
    (palabras/min o px/s), tamaño, espejo, guía central; scroll con `requestAnimationFrame`;
    botones Iniciar/Pausar/Reiniciar; cuenta atrás que arranca el scroll y la grabación a
    la vez; atajos `Espacio` (scroll), `M`/`N` (marcadores), `R` (reiniciar), `Esc`
    (cerrar teleprompter). Funciona aunque la API esté caída para escribir el guion; los
    guiones guardados muestran el error.
- **Editor** (`project-editor.tsx`): nueva tarjeta **Marcadores** (consulta
  `/api/videos/:id/markers`): lista con tiempo, tipo, nota editable, botón «Ir» (seek),
  «Cortar retake» (si tiene rango) y borrar; pines en la timeline (encima de las barras de
  overlays). Sin marcadores, no ocupa espacio.
- Hooks/componentes nuevos: `apps/web/src/lib/recorder.ts` (canvas + getUserMedia +
  MediaRecorder + cola de chunks; lógica pura testeable donde se pueda),
  `components/teleprompter.tsx`, `components/marker-list.tsx` o integrado en editor.
  `lib/api.ts` ampliado con sesiones, marcadores, guiones y cut-from-marker.

## Ficheros

```
apps/server/drizzle/0006_recording_markers_scripts.sql
apps/server/src/db/{markers,scripts}.ts
apps/server/src/services/{recordings,markers,scripts}.ts
apps/server/src/routes/{recordings,markers,scripts}.ts
apps/server/src/services/projects.ts                 addCut con payload / addCutFromMarker
apps/server/src/app.ts, apps/server/src/cli/clean.ts
apps/server/test/{recordings,markers,scripts}.test.ts
apps/web/src/pages/record.tsx
apps/web/src/lib/recorder.ts
apps/web/src/components/{teleprompter,markers-panel}.tsx
apps/web/src/pages/project-editor.tsx, App.tsx, components/layout.tsx, lib/api.ts
packages/shared/src/schemas/{markers,recordings,scripts}.ts
packages/shared/src/recording/timeline.ts
packages/shared/test/{markers,recordings}.test.ts
docs/{architecture,plan-f5,troubleshooting}.md, AGENTS.md, README.md
```

## Pruebas

- **Unitarias (toolbox)**
  - `clampMarkersToDuration`: marcadores válidos, rango invertido, `endMs <= timeMs`,
    tiempos > duración, lista vacía, rango abierto al final de grabación.
  - Schemas: marcador puntual vs rango, `finish` con/sin proyecto, guion largo máximo.
  - `RecordingsService` con fake probe/streams: crear sesión, append de varios chunks
    (contenido concatenado correcto), 404 de sesión desconocida, 413 por límite, finish
    con ffprobe válido (crea vídeo original 0444 + marcadores), extensión inválida,
    vídeo sin dimensiones, duplicado 409, cancel borra temporal.
  - `MarkersRepo` + cut desde marcador: proyecto + vídeo, marcador `retake` con rango crea
    corte `reason: 'retake'`, payload `{markerId}`, versión nueva; marcador puntual sin
    rango → 400; marcador de otro vídeo → 404; override de rango; borrar marcador no borra
    corte; el historial restaura el corte.
  - `ScriptsRepo`: CRUD y validación de longitudes.
  - `ProjectService` no regresiona: los tests existentes siguen pasando con `addCut`
    extendido.
- **Integración real (Chrome con fake media stream)**
  - Lanzar el contenedor y un Chrome headless con `--use-fake-device-for-media-stream
    --use-fake-ui-for-media-stream` (o grabación manual desde Chrome del host en
    `127.0.0.1:3000/#/record`), automatizando con CDP: activar cámara, grabar ~8 s,
    pulsar `M` dos veces y `N`, detener; comprobar `video` creado en `uploads/<id>/
    original.webm` (`ffprobe` 1080×1920, 30 fps, vp9/vp8 + opus, duración ≈8 s), marcadores
    guardados con tiempos coherentes, proyecto creado y `prepare_video` en `done` (proxy
    720×1280, thumb, waveform).
  - Convertir el `retake` en corte y ver la duración de salida bajar y la versión nueva;
    exportar con F4 y comprobar que el MP4 se genera desde el vídeo grabado.
  - Probar rechazos: contexto/permisos denegados (mensaje), `finish` de sesión inexistente
    404, chunk demasiado grande 413, cancelar deja `temp/recordings` vacío.
- **Manual**: `make dev` en 127.0.0.1:5173, activar cámara, cargar guion guardado, usar
  teleprompter + cuenta atrás, grabar con marcadores, detener y abrir el proyecto; comprobar
  que el editor muestra pines y permite cortar el retake; recargar y ver persistencia de
  marcadores y guiones; comprobar la página con la API caída (mensajes legibles).

## Riesgos

1. **Soporte de `MediaRecorder`/códecs** según navegador: Chrome Linux con VP9/Opus es el
   objetivo; se detecta `MediaRecorder.isTypeSupported` y se avisa si no hay ninguno.
2. **WebM por chunks**: se verifica que concatenar los `dataavailable` produce un WebM
   válido (cabecera en el primer chunk, sin adjuntar metadatos al `stop`); si algún
   navegador escribe algo especial al final, se enviará como último chunk y ffprobe lo
   validará antes de aceptar.
3. **Sincronía labios/imagen y medidor de audio**: `canvas.captureStream(30)` + pista de
   audio de getUserMedia; se comprueba en la verificación real que el audio existe y la
   duración coincide. No se reproduce el micro por altavoces (evita realimentación).
4. **Rendimiento del canvas** a 1080×1920@30 en equipos modestos: si `requestAnimationFrame`
   va justo, el canvas mantiene 30 fps por `captureStream`; se mide en la verificación y se
   documenta. Se puede bajar la resolución si el usuario lo necesita en el futuro.
5. **Tamaño de chunks y memoria**: 2 s por chunk mantiene el buffer pequeño; el servidor
   escribe a disco en append y limita por tamaño; si un chunk falla no se finaliza a ciegas.
6. **Permisos y contexto seguro**: solo `127.0.0.1`/`localhost`; documentado y detectado en
   la UI. En Chrome headless de verificación se usan flags de dispositivo falso.
7. **Sesiones huérfanas tras reinicio**: quedan `.part` en `temp/recordings`; `clean.ts`
   las borra a las 24 h; no se pueden finalizar porque la sesión no está en memoria.

## Pregunta abierta

Además de los marcadores de grabación (`M` toma falsa y `N` nota), ¿quieres que la página
de Grabación incluya un botón para **añadir marcadores durante la reproducción** (sin
grabar) o lo dejamos solo para el editor y la grabación en vivo?

---

## Resultado (cerrado)

Implementado y verificado con la imagen real (Chrome Headless con dispositivo falso):

- **Migración 0006**: `markers` (punto o rango, ligados al vídeo) y
  `teleprompter_scripts`; `clean.ts` limpia `temp/recordings/*` con más de 24 h.
- **API de grabación con WebM real** (VP9/Opus 1080×1920, 3,0 s partido en 7 chunks):
  sesión → chunks concatenados en orden → `finish` con 3 marcadores y proyecto →
  vídeo `toma-api.webm` 3008 ms, proyecto creado, `prepare_video` por VAAPI `done`
  (proxy 720×1280, thumb, waveform); marcador con `endMs` fuera de duración acotado a
  3008; `cut` del retake 500–1500 → salida 2008 ms y versión «toma marcada»; marcador
  puntual sin rango → 400. Guiones: POST/PATCH/GET/DELETE.
- **Grabación real desde la UI** (Chrome headless, `--use-fake-device-for-media-stream`
  y automatización CDP): activar cámara (canvas 1080×1920 con píxel verde del vídeo
  falso), guardar guion, abrir/cerrar teleprompter, contar 3 s, grabar ~5,8 s con
  `M` (toma falsa) y `N` (nota), subir chunks (2–3 chunks, ~0,7–0,8 MB), `finish` y
  ver «Grabación guardada» + proyecto + proxy `done`. Resultado: vídeo
  `grabacion-….webm` **5862 ms**, 1080×1920, VP9 + Opus, **fps 29,97** (proxy 720×1280
  **30 fps / 175 frames**), 2 marcadores (`retake` 2031–3332 y `note` 4235), corte
  retake → salida 4561 ms. Export F4 desde ese proyecto: **4567 ms**, 1080×1920 30 fps
  H.264/AAC, `h264_nvenc`, 333 506 bytes.
- **Incidencia resuelta**: MediaRecorder escribe WebM «en vivo» sin duración y con
  timebase de 1 ms → `ffprobe` daba duración nula y `r_frame_rate 1000`; `RecordingsService`
  hace un remux `-c copy` cuando falta duración/dimensiones y normaliza el fps guardado
  a 30 si llega >120; el proxy pasa a filtrar `fps=30,scale=…` para no duplicar frames.
- **Fix UI**: el botón «Grabar» fallaba con `POST /api/recordings` sin cuerpo JSON
  (corregido con `{}`); al parar la cámara se limpia el canvas.
- **UI**: página `#/record` (preview canvas, medidor de audio, dispositivos, espejo,
  cuenta atrás, REC, marcadores en vivo, subida con reintento, guion/teleprompter con
  scroll, guardado y atajos) y tarjeta Marcadores en el editor con pines en la timeline,
  edición de nota, borrado, «Nota en esta posición» y «Cortar toma».

**Tests**: 143 en TypeScript (59 shared + 84 server; 12 nuevos de grabación, marcadores
y guiones) + 12 pytest. `make typecheck` y `make test` en verde. Datos sintéticos y
guiones de prueba borrados; la biblioteca queda como estaba (`mono.mp4`).
