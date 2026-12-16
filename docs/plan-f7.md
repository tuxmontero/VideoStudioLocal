# Plan F7 — Remotion avanzado y automatizaciones

> Documento de trabajo. Se actualiza al cerrar la fase y se resume en `docs/architecture.md`.
> **Estado: implementado y verificado** (ver «Resultado» al final).

## Alcance

1. **Composición avanzada (branding, transiciones y tarjeta de gancho)**:
   - **Marca de agua** (imagen de la biblioteca) en una esquina, con tamaño relativo,
     opacidad y margen configurables.
   - **Barra de progreso** fina (arriba o abajo) que crece con la reproducción.
   - **Tarjeta de gancho** al inicio (texto, duración, estilo, animación) que puede
     reutilizar un gancho de las sugerencias IA.
   - **Transiciones** entre segmentos conservados: fundido a negro con caída/entrada de
     audio (`fade`) o corte seco (`none`), sin cambiar la duración de la línea de tiempo.
2. **Subtítulos avanzados**: nuevas animaciones por palabra (`pop`, `bounce`, `karaoke`)
   además de `word`/`phrase`/`none`, con la misma `CaptionOverlay` en preview y render.
3. **Autoedición en un clic** por proyecto: receta configurable (quitar silencios con
   preset, quitar muletillas si hay transcripción, activar subtítulos y exportar al
   terminar) ejecutada por un job `auto_edit` con progreso, pausa y cancelación; todas
   las mutaciones dejan su versión en el historial y se pueden restaurar.
4. **Carpeta vigilada** `${DATA_DIR}/watch`: al soltar un vídeo en `watch/` la app lo
   ingiere en la biblioteca (copia, dedupe SHA-256, el fichero original de `watch/` no
   se toca ni se borra), encola el proxy y opcionalmente crea el proyecto. Se activa y
   configura desde una página **Automatizaciones** (`#/automations`), desactivada por
   defecto.

Fuera de F7: compras/licencias de Remotion, integraciones externas/cloud, automatizaciones
por webhooks o cron arbitrarias, transcripción automática dentro de la autoedición (se
requiere transcripción previa si se piden muletillas/subtítulos; se indica en la UI),
subtítulos traducidos aplicados (la traducción F6 sigue siendo texto), edición de audio
por overlay.

## Decisiones que conviene discutir antes de escribir código

1. **Los ajustes avanzados viven con los de salida**. Se añade `advanced_json` a
   `project_output_settings` (migración con `ALTER TABLE`); los proyectos existentes
   sin columna/valor usan `DEFAULT_ADVANCED_OUTPUT_SETTINGS` (sin branding, sin
   transición, subtítulos como antes). `OutputSettingsSchema` gana el campo `advanced`
   con default para no romper los datos de F4. Un watermark usa `mediaId` de la
   biblioteca (solo imágenes); borrar un medio usado como marca de agua devuelve `409`
   (además de la protección de overlays de F4b).
2. **Marca de agua, barra y gancho son capas de Remotion, no filtros FFmpeg.**
   `ExportProps` gana `advanced: RenderAdvanced` (URL de la imagen de la marca, esquina,
   opacidad, barra, tarjeta). Se renderizan en un `BrandingLayer` entre overlays y
   subtítulos (la marca de agua es una `<Img>` con opacidad y tamaño relativos; la barra
   usa `frame / durationInFrames`; la tarjeta de gancho es un bloque de texto animado
   con `interpolate`). La preview usa las mismas props y por tanto coincide.
3. **Transición `fade` sin cambiar duraciones.** Cada segmento conservado mantiene su
   duración exacta: en los primeros y últimos `durationMs` del segmento la opacidad del
   vídeo baja a negro (fondo de la composición) y el audio hace `afade in/out` en cada
   tramo de voz antes del `concat` (en `buildAudioGraph`, con `transition` en las
   opciones). No se solapan segmentos ni se recorta contenido; la duración de salida
   sigue siendo exactamente `timeline.outputDurationMs`. `durationMs` 100–1000 ms
   (por defecto 300). El fundido visual se implementa con un componente por segmento que
   conoce su frame local.
4. **Animaciones avanzadas de subtítulos**: se amplía `SUBTITLE_ANIMATIONS` con
   `'pop' | 'bounce' | 'karaoke'` manteniendo los valores actuales (compatible con
   estilos guardados). En `CaptionOverlay`:
   - `pop`: la palabra activa escala de 1 a ~1.12 y vuelve.
   - `bounce`: la palabra activa sube ~0.12em con rebote suave.
   - `karaoke`: la palabra activa se pinta con `highlightColor` progresivamente según
     `(t - start)/(end - start)` (barrido de color por `background-clip: text` o capa
     superpuesta); las demás quedan en `color`.
   Se añade un preset opcional `neon` si encaja visualmente; no es obligatorio.
5. **Autoedición como job orquestado, no como cadena de jobs encadenados a mano.**
   Nuevo tipo `auto_edit` (pausable, sin carril de encoder):
   - `planStart` devuelve `{ok:true, decision:null}` (solo lee audio y muta SQLite).
   - Etapas: `silencios` (reutiliza la lógica de `detect_silence` extraída a una función
     compartida `analyzeSilences()`: volumedetect → silencedetect → plan; usa
     `registerProcess` para pausa/cancelación), luego mutaciones en `ProjectService`
     (aplicar los cortes de silencio como una versión `automatización: silencios`,
     quitar muletillas si hay transcripción como versión `automatización: muletillas`,
     activar subtítulos en `OutputService`), y si `exportAfter` llama a
     `ExportsService.createQueued` (inserta un job `export_video` que el JobRunner
     arrancará al terminar este, tras `settle()`). Todo dentro de transacciones y con
     snapshots; si se cancela durante la fase FFmpeg no se muta nada.
   - Validación al encolar (`POST .../automation/run`): si `enableSubtitles` (o
     `exportAfter` con subtítulos del proyecto activos) y no hay transcripción con
     palabras → `422` claro antes de crear el job. Si `removeFillers` está activo y no
     hay transcripción, se omite (aviso en el resultado/log).
   - Receta por proyecto en `project_automations` (1:1, JSON): `{ removeSilences,
     silencePreset, removeFillers, enableSubtitles, exportAfter }` con defaults
     `true, 'normal', true, true, false`. El job es re-ejecutable: si no quedan
     silencios/muletillas, termina `done` sin crear versiones vacías y lo indica.
6. **Carpeta vigilada con copia y dedupe, nunca destructiva**:
   - El watcher hace polling cada 5 s (sin dependencias nuevas) sobre
     `${DATA_DIR}/watch` (solo ficheros de nivel superior con extensiones de vídeo
     admitidas, no ocultos, tamaño > 0). Exige estabilidad: mismo tamaño y `mtime` en
     dos pasadas consecutivas (≥ 2,5 s) antes de ingerir, para no leer copias a medias.
   - `WatchService` registra cada intento en `watch_imports` (`path, mtime_ms,
     size_bytes, video_id, status ingested|duplicate|error, error`) con `UNIQUE(path,
     mtime_ms, size_bytes)`: si el fichero no cambió no se vuelve a procesar; si se
     reemplaza por otro contenido, se vuelve a intentar.
   - La ingesta usa `VideoService.ingest` con `createReadStream` (mismo validador,
     ffprobe, SHA-256 y original `0444`); un 409 de duplicado se registra como
     `duplicate` con el `videoId` existente y no es error. Al ingerir: encola
     `prepare_video`, y si `createProject` está activo crea el proyecto (nombre como
     el vídeo). El fichero de `watch/` se queda donde está; el usuario decide borrarlo.
   - Ajustes globales en la tabla `settings` existente, clave `watch_folder`:
     `{ enabled: boolean, createProject: boolean, prepare: boolean }` por defecto
     `{ enabled: false, createProject: true, prepare: true }`. La API expone además la
     ruta vigilada. El watcher arranca/para al cambiar el ajuste (y en `onReady` si está
     activo); `scanOnce()` es testeable sin temporizadores.
7. **Página Automatizaciones** (`#/automations`): tarjeta de carpeta vigilada (estado,
   ruta `/data/watch` en el host `~/VideoStudio/watch`, toggles, lista de últimas
   importaciones con enlace al vídeo/proyecto y errores) y explicación del formato de
   archivo. La receta de autoedición vive en el editor (tarjeta **Autoedición**) para
   tener a mano la transcripción y los ajustes de subtítulos/export.
8. **Compatibilidad de exports existentes.** `ExportParamsSchema` añade `advanced`
   con default para que los `params_json` de F4–F6 sigan validando; el handler construye
   las props con `advanced` si existe. Los snapshots de export guardan el estado
   avanzado (marca/barra/gancho/transición) y la ruta del medio de marca para no depender
   de cambios posteriores.
9. **La autoedición no usa IA**. No llama a ningún proveedor; es determinista (silencio
   por preset + muletillas por lista). Si se quiere gancho IA, se sigue usando la
   tarjeta Sugerencias en F6 y se copia el texto a la tarjeta de gancho.

## Esquema de base de datos (migración `0008_advanced_automations.sql`)

```sql
-- Ajustes avanzados de composición (branding, transición, subtítulos) por proyecto.
ALTER TABLE project_output_settings ADD COLUMN advanced_json TEXT;

-- Receta de autoedición por proyecto (1:1).
CREATE TABLE project_automations (
  project_id  TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  config_json TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- Historial de la carpeta vigilada (evita reprocesar el mismo fichero).
CREATE TABLE watch_imports (
  id           TEXT PRIMARY KEY,
  path         TEXT NOT NULL,
  mtime_ms     INTEGER NOT NULL,
  size_bytes   INTEGER NOT NULL,
  video_id     TEXT REFERENCES videos(id) ON DELETE SET NULL,
  status       TEXT NOT NULL CHECK (status IN ('ingested', 'duplicate', 'error')),
  error        TEXT,
  created_at   INTEGER NOT NULL,
  UNIQUE (path, mtime_ms, size_bytes)
);

CREATE INDEX watch_imports_created ON watch_imports(created_at DESC);
```

Los ajustes globales de la carpeta vigilada se guardan en `settings` (clave
`watch_folder`), sin tabla nueva.

## Aritmética y contratos en `packages/shared`

- `schemas/subtitles.ts`: `SUBTITLE_ANIMATIONS` pasa a
  `['word','phrase','none','pop','bounce','karaoke']`; presets existentes intactos (y
  opcionalmente `neon`).
- `schemas/advanced-output.ts` (o dentro de `exports.ts`):
  `AdvancedOutputSettingsSchema`:
  `{ transition: { type:'none'|'fade', durationMs }, watermark: { mediaId, corner,
  widthRatio, opacity, marginPx } | null, progressBar: { color, heightPx, position,
  marginPx } | null, hookCard: { text, durationMs, position, fontSize, color,
  backgroundColor, backgroundOpacity, animation, uppercase } | null }`;
  `DEFAULT_ADVANCED_OUTPUT_SETTINGS`. Validaciones de rangos (duración transición
  100–1000, opacidad 0–1, texto del gancho max 300…).
- `schemas/exports.ts`: `OutputSettingsSchema` incluye `advanced` con default;
  `UpdateOutputBodySchema` acepta `advanced?`.
- `schemas/automations.ts`: `AutoEditConfigSchema` (`removeSilences` bool,
  `silencePreset` enum, `removeFillers` bool, `enableSubtitles` bool,
  `exportAfter` bool), `WatchSettingsSchema` (`enabled`, `createProject`,
  `prepare`), `WatchImportSchema`, `WatchStateSchema` (`settings`, `watchDir`,
  `imports`), `RunAutoEditResponseSchema` (`jobId`), `AutoEditStateSchema`
  (`config`).
- `export/props.ts`: `ExportProps.advanced` con `RenderAdvanced`:
  `transition {type, durationInFrames}`, `watermark {url, corner, widthRatio, opacity,
  marginPx}|null`, `progressBar {color,heightPx,position,marginPx}|null`,
  `hookCard {...}|null`. `buildExportProps()` recibe `advanced` y
  `watermarkMediaPath` y las resuelve (URL con `mediaBaseUrl` en render).
- `schemas/jobs.ts`: `JOB_TYPES` añade `'auto_edit'`.

## Servidor

- `db/output-settings.ts`: lee/guarda `advanced_json` con
  `DEFAULT_ADVANCED_OUTPUT_SETTINGS` si es null; `projectsUsingWatermark(mediaId)`
  para bloquear el borrado de medios.
- `db/automations.ts`: receta por proyecto (`get/save`); `db/watch-imports.ts`
  (`insert/findExisting/list/recent`); `db/settings.ts` mínimo `getJson/setJson`
  sobre la tabla `settings`.
- `services/output.ts`: valida/actualiza `advanced`; si hay `watermark.mediaId`
  comprueba que el medio existe y es imagen.
- `services/silence.ts`: extrae `analyzeSilences({ videoPath, durationMs, preset, runner,
  signal, onProgress, onSpawn })` reutilizada por `detect_silence` y `auto_edit`
  (mismo comportamiento y tests).
- `services/automation.ts`:
  - `getConfig/updateConfig/projectAutomationState`;
  - `run(projectId)` valida y encola `auto_edit` con payload `{ projectId }`, devolviendo
    `jobId`;
  - `createAutoEditHandler(...)`: etapas `silencios` (5–60 %), `aplicar` (60–80 %:
    aplicar cortes de silencio + quitar muletillas + activar subtítulos; si no hay nada
    que cambiar no crea versiones vacías) y `export` (80–100 %: si `exportAfter`,
    `exports.createQueued`; el job `export_video` encolado arranca al hacer `settle`
    del `auto_edit`). Cancelar durante silencios no muta; un error al encolar el export
    no revierte la edición versionada.
  - `ProjectService`: reutilizar `applySilence` (con una `silence_detection`
    recién insertada para trazabilidad) y `removeFillers`, o un método que agrupe las
    mutaciones; evitar duplicar lógica.
- `services/watch.ts`: `WatchService` con `getState()`, `updateSettings()`,
  `start()/stop()`, `scanOnce(options?: { ignoreStability?: boolean })`; usa
  `VideoService.ingest`, crea proyecto con `ProjectService.create` si procede, encola
  `prepare_video`, registra `watch_imports`. El scheduler se arranca en `onReady`
  según el ajuste persistido y se actualiza al cambiarlo; `setInterval(...).unref()`.
- `routes/automations.ts`: `GET/PUT /api/projects/:id/automation`,
  `POST /api/projects/:id/automation/run`; `GET/PUT /api/watch`,
  `GET /api/watch/imports` (o incluido en `GET /api/watch`); registro en `app.ts`
  (`onReady`/arranque del watcher, cierre en `onClose`).
- `app.ts`: registrar `auto_edit` en handlers y `planStart` (sin carril); servicio
  `automation` y `watch`.
- `services/exports.ts`: snapshot incluye `advanced` y ruta de la imagen watermark
  (resuelta con `MediaRepo`); handler pasa `advanced`/`watermarkMediaPath` a
  `buildExportProps`; `buildAudioGraph`/pass opciones `transition` para los `afade`.
- `services/audio-chain.ts`: opción `transition: { type, durationMs }`; por segmento
  añade `afade=t=in:st=0:d=…` y `afade=t=out:st=segDur-d:d=…` cuando `type==='fade'`
  (duración limitada a la mitad del segmento).

## Composición Remotion

- `BrandingLayer.tsx`: marca de agua (`<Img>` absoluta con posición/esquina/margen/
  opacidad), barra de progreso (`width: frame/durationInFrames`), tarjeta de gancho
  (texto centrado/arriba/abajo con fondo opcional y animación `fade|pop|slide`,
  visible los primeros `durationMs`). Orden de capas en `VideoComposition`:
  vídeo base → overlays → branding (marca/barra/gancho) → subtítulos; la marca de agua
  y barra van encima de overlays pero debajo de subtítulos; la tarjeta de gancho encima
  de todo salvo subtítulos.
- Transición `fade`: cada segmento se envuelve en un `SegmentPlayer` que conoce su
  frame local y aplica `opacity = min(1, local/dur, (dur-1-local)/dur)` con
  `transitionFrames = round(durationMs * fps / 1000)` (si `transition.type === 'fade'`);
  si hay overlay de layout split activo, se mantiene el reencuadre actual.
- `CaptionOverlay.tsx`: nuevas animaciones `pop`, `bounce`, `karaoke` (cálculo puro
  por palabra/frame); tests de `buildExportProps` no cambian de forma incompatible.

## API

| Método y ruta | Uso |
|---|---|
| `GET/PUT /api/projects/:id/output` | (existente) incluye `advanced` (marca, barra, gancho, transición) |
| `GET/PUT /api/projects/:id/automation` | receta de autoedición del proyecto |
| `POST /api/projects/:id/automation/run` | valida y encola `auto_edit` (202 `{ jobId }`); 422 si subtítulos sin transcripción |
| `GET/PUT /api/watch` | ajustes de carpeta vigilada + ruta + últimas importaciones |
| `GET /api/watch/imports` | historial paginado de importaciones |
| `POST /api/jobs/:id/pause|resume|cancel` | (existente) aplica también a `auto_edit` |
| `DELETE /api/media/:id` | (existente) además 409 si es marca de agua de algún proyecto |

## UI

- **Editor**:
  - Tarjeta **Composición avanzada** (o dentro de Subtítulos y audio): selector de
    animación de subtítulos (`word`, `pop`, `bounce`, `karaoke`, `phrase`, `none`),
    transición entre tramos (`none`/`fade` + duración), marca de agua (elegir imagen de
    la biblioteca, esquina, tamaño, opacidad, margen, quitar), barra de progreso (color,
    grosor, arriba/abajo, margen, activar) y tarjeta de gancho (texto, duración,
    posición, tamaño, colores, animación; botón «Usar este gancho» junto a sugerencias
    de tipo `hook` que copia el texto a la tarjeta).
  - Los cambios se guardan con «Guardar ajustes» (y al exportar se envían igual); la
    vista final del Player los muestra en vivo.
  - **Autoedición**: toggles Quitar silencios (+ preset), Quitar muletillas, Activar
    subtítulos, Exportar al terminar; Guardar receta; botón **Autoeditar** que encola
    el job y muestra progreso/etapa con pausa/cancelar (reutiliza `getJob` y los
    endpoints de jobs). Al terminar invalida proyecto/versiones/exports y avisa de las
    versiones creadas.
- **Página Automatizaciones** (`#/automations`, nav «Auto»):
  - Carpeta vigilada: ruta visible `/data/watch` (y pista `~/VideoStudio/watch`),
    interruptor Activar, toggles Crear proyecto / Preparar proxy, botón Guardar;
    explicación de «copia los vídeos aquí y aparecerán en la biblioteca; el archivo
    original no se borra»; tabla de últimas importaciones con hora, fichero, estado
    (ingerido / duplicado / error), enlace al vídeo/proyecto y error legible.
- Componentes: `components/advanced-composition.tsx` (o integrado en export-panel),
  `components/automation-panel.tsx`, `pages/automations.tsx`; API en `lib/api.ts`.

## Ficheros

```
apps/server/drizzle/0008_advanced_automations.sql
apps/server/src/db/{automations,watch-imports,settings}.ts + cambios en output-settings.ts
apps/server/src/services/{automation,watch}.ts + cambios en silence.ts, audio-chain.ts, exports.ts, output.ts, projects.ts
apps/server/src/routes/automations.ts + cambios en projects.ts/app.ts
apps/web/src/pages/automations.tsx
apps/web/src/components/{auto-edit-panel,advanced-composition}.tsx
apps/web/src/pages/project-editor.tsx, components/suggestions-panel.tsx (usar gancho), App.tsx, layout.tsx, lib/api.ts
packages/shared/src/schemas/{advanced-output,automations}.ts + cambios en subtitles.ts, exports.ts, jobs.ts
packages/shared/src/export/props.ts, index.ts
packages/remotion/src/{BrandingLayer,SegmentPlayer,VideoComposition,CaptionOverlay}.tsx + Root.tsx default props
apps/server/test/{automation,watch,advanced-composition}.test.ts
packages/shared/test/{advanced,automations}.test.ts
docs/{architecture,plan-f7,troubleshooting}.md, AGENTS.md, README.md, .agents/skills/remotion-composition/SKILL.md
```

## Pruebas

- **Unitarias (toolbox, sin red)**
  - Schemas: rangos de advanced (transición/opacidad/gancho), columna advanced
    retrocompatible con ajustes F4 sin campo; config de autoedición y watch; animaciones
    nuevas de subtítulos aceptadas y estilos antiguos siguen validando.
  - `buildExportProps`: watermark URL/frames, progressBar, hookCard ventana, transición;
    sin advanced = props por defecto; audio-chain con `fade` añade `afade` in/out por
    segmento acotado a la mitad del tramo y no cambia la duración.
  - `OutputService`: guarda/lee advanced; watermark exige medio imagen existente;
    `projectsUsingWatermark` bloquea `DELETE /api/media/:id` con 409.
  - `analyzeSilences` extraída: mismos resultados que F2 (test de regresión del parser).
  - `auto_edit` con fakes: sin silencios no crea versiones vacías; con silencios y
    transcripción crea cortes/muletillas/subtítulos y versiones; 422 sin transcripción
    si subtítulos; pausa/cancelación durante FFmpeg no muta; `exportAfter` inserta job
    `export_video`; con `removeFillers` sin transcripción lo omite sin fallar.
  - `WatchService`: fichero estable → `VideoService.ingest` (fake probe) crea vídeo +
    job prepare + proyecto, registra `watch_imports`; segunda pasada no reprocesa; mismo
    contenido en otro fichero → duplicate 409; archivo inestable espera; extensión no
    vídeo ignorada; archivo con error registra error y no rompe; disabled no escanea;
    fichero original de `watch` sigue existiendo e intacto.
  - Snapshot de export con advanced y compatibilidad de params antiguos (defaults).
- **Integración real (GPU/Chrome, datos locales)**
  - Proyecto sintético con silencios y muletillas: ejecutar autoedición con
    quitar silencios + muletillas + subtítulos + exportar; ver job `auto_edit` en
    `done`, versiones nuevas, export encolado y terminado; `ffprobe` duración ±1 frame
    respecto a la nueva timeline y loudness −14 ±1; probar pausa durante detección y
    cancelación sin mutar.
  - Export con marca de agua + barra + tarjeta de gancho + transición fade y subtítulos
    `pop/karaoke`: extraer fotogramas al inicio (gancho), mitad (barra parcial, marca de
    agua y subtítulo animado), en un borde de corte (fotograma oscurecido por el fade) y
    comprobar visualmente; duración sigue igual y audio con caída en bordes.
  - Carpeta vigilada: activar por API/UI, copiar un MP4 sintético a
    `~/VideoStudio/watch/`, esperar 2 pasadas (~7 s) → vídeo en biblioteca, proyecto
    creado, prepare `done`, importación en la tabla; volver a escanear no duplica; copiar
    el mismo fichero con otro nombre → `duplicate`; borrar el archivo de `watch` de
    prueba (no lo borra la app) y limpiar datos sintéticos.
  - UI: capturas de la página Automatizaciones y del editor con tarjeta Autoedición y
    Composición avanzada; comprobar con la API caída que las páginas muestran error
    legible.
- **Manual**: `make dev`, editar subtítulos avanzados/branding y ver la vista final,
  guardar receta y autoeditar, soltar un vídeo en `watch/` y verlo aparecer.

## Riesgos

1. **Transición fade y audio**: los `afade` acortan ligeramente la voz en los bordes de
   cada corte; se acotan a `min(durationMs, mitadDelSegmento)` y se valida con loudness
   y duración de salida. Si un segmento es muy corto no se aplica fade de audio para no
   vaciarlo.
2. **Rendimiento de Remotion**: marca de agua/barra/gancho son capas ligeras; las
   animaciones por palabra se calculan por frame sin estado; se mantiene `concurrency=2`.
3. **Autoedición destructiva en apariencia**: todas las mutaciones crean versiones
   (`automatización: …`) y se pueden restaurar; cancelar antes de mutar no toca la EDL.
   Un error al encolar el export no revierte la edición ya versionada.
4. **Carpeta vigilada**: copias a medias, archivos enormes o repetidos; se exige
   estabilidad, tamaño>0, extensiones admitidas, dedupe SHA-256 y registro en
   `watch_imports`. El watcher nunca borra ni mueve ficheros de `watch/`; si el usuario
   elimina el fichero, la biblioteca conserva su copia en `uploads/`. Activar por
   defecto sería intrusivo: queda desactivado hasta que se active.
5. **Watcher y hot-reload/dev**: en `make dev` el servidor puede reiniciarse con
   frecuencia; el watcher se arranca de nuevo desde ajustes y `watch_imports` evita
   reprocesar. El intervalo usa `unref()` y se limpia en `onClose`.
6. **Borrado de medios**: un medio puede ser overlay o marca de agua; ambas
   comprobaciones deben devolver 409 con contexto antes de borrar ficheros.
7. **Compatibilidad de exportaciones antiguas**: los `params_json` de F4–F6 no tienen
   `advanced`; el schema debe aplicar defaults sin invalidar exports históricos.

## Pregunta abierta

¿Incluimos las dos automatizaciones en F7 (receta de **autoedición** por proyecto +
**carpeta vigilada** `watch/`) o prefieres dejar la carpeta vigilada fuera y limitar F7
a autoedición + Remotion avanzado?

---

## Resultado (cerrado)

Implementado y verificado con la imagen real (9 migraciones, Chrome headless, NVENC):

- **Composición avanzada**: por proyecto se configuró marca de agua (logo de la biblioteca,
  esquina superior derecha, 18 % ancho, opacidad 0,85), barra de progreso inferior, tarjeta
  de gancho animada (`pop`, 2,5 s), transición `fade` de 300 ms y subtítulos
  `karaoke`. El export generado (**14 633 ms**, 1 307 340 bytes, 1080×1920 30 fps
  H.264/AAC 48 kHz estéreo, `h264_nvenc`, loudness **−14,30 LUFS**) verificó con
  fotogramas: 0,3 s y 2,0 s con tarjeta de gancho + marca + barra + barrido karaoke en la
  palabra activa; 3,0 s sin tarjeta; 4,2 s en el borde del corte con la base en negro por
  el fundido (marca y barra siguen visibles); 6,0 s normal con subtítulo. La duración
  final quedó a 23 ms (0,7 frame) de la timeline. Los `afade` de audio se validaron en
  tests unitarios (in/out por tramo, acotados a la mitad si el tramo es corto).
- **Autoedición real** sobre habla sintética de 19,98 s con dos silencios de 1,5 s y
  muletillas: receta con silencios `normal`, muletillas, subtítulos y export; job
  `auto_edit` `done` en <2 s (log `autoedición terminada`), 7 cortes (3 silencios:
  4770–6558, 12379–14225, 19597–19889; 4 grupos de muletillas), salida 14 610 ms,
  versiones «automatización: muletillas» (7) y «automatización: silencios» (3) +
  creación, subtítulos activados y export encolado automáticamente `running → done`.
- **Carpeta vigilada**: activada por API; al copiar un MP4 sintético de 2 s en
  `~/VideoStudio/watch/test-watch.mp4` el watcher lo ingirió (vídeo 1080×1920 2000 ms,
  proyecto creado, prepare `done` con proxy/thumbnail/waveform, importación
  `ingested`); el SHA-256 del archivo original de `watch/` quedó idéntico. Copiarlo
  como `test-watch-copy.mp4` se registró como `duplicate` con el mismo `videoId`.
  Desactivada y limpiados archivo, datos e historial de prueba.
- **UI**: página Automatizaciones con ruta, toggles, aviso y tabla de importaciones;
  editor con Composición avanzada (animación de subtítulos, transición, marca, barra,
  tarjeta de gancho), Autoedición (receta, progreso, pausa/cancelar) y sugerencias IA
  con «Usar como tarjeta»; capturas revisadas con Chrome headless.

**Tests**: 175 en TypeScript (71 shared + 104 server; 14 nuevos de composición avanzada,
audio con fade, autoedición, watch folder y snapshot de export) + 12 pytest.
`make typecheck` y `make test` en verde. La biblioteca queda como estaba (`mono.mp4`);
la carpeta vigilada queda desactivada y vacía.
