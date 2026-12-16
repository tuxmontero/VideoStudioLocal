# Plan F4b — biblioteca de medios, overlays y anotaciones

> Documento de trabajo. Se actualiza al cerrar la fase y se resume en `docs/architecture.md`.
> **Estado: implementado y verificado** (ver «Resultado» al final). Decisión aprobada: los
> clips overlay son solo imagen; el audio de fondo sigue siendo la música de F4.

## Alcance

1. **Biblioteca de medios** reutilizable (imágenes y clips de vídeo) subida desde la UI:
   validación con ffprobe, dedupe por SHA-256, miniatura, metadatos y borrado seguro.
2. **Overlays de medios** sobre la EDL: imagen o vídeo colocado en la composición con
   layouts \`fullscreen\`, \`pip\`, \`split_top\`, \`split_bottom\` o \`free\` (rect
   normalizado), opacidad, animación de entrada/salida y duración anclada a **tiempo de
   origen** o a **palabras** de la transcripción.
3. **Anotaciones vectoriales** (flecha, círculo, rectángulo, subrayado, resaltado) como
   una capa SVG por encima del vídeo, con el mismo anclaje y ventana temporal.
4. **Edición cómoda**: tarjeta Overlays/anotaciones en el editor, barras en la timeline,
   vista previa en el Player de Remotion y estado de overlays huérfanos con opción de
   reanclar o borrar (nunca se borran solos).
5. **Render/export**: las mismas props de overlays alimentan preview y render; el export
   actual incluye todas las capas y respeta los cortes (un overlay que cae entero en un
   corte queda huérfano y no se dibuja).

Fuera de F4b: grabación y teleprompter (F5), sugerencias con IA (F6), ecualización por
overlay, máscaras/recorte libre (chroma key), animaciones avanzadas de keyframes
(F7), edición de overlays por pista multicapa con orden arbitrario complejo.

## Decisiones que conviene discutir antes de escribir código

1. **Los overlays viven en la EDL, en source time.** Tabla \`edl_overlays\` junto a
   \`edl_cuts\`; nunca se guardan en tiempo de salida. El rango visible en la salida se
   deriva con \`resolveOverlayWindow(overlay, timeline)\` recortando por los segmentos
   conservados (un overlay que cruza un corte se compacta en la salida; si todos sus
   tramos caen en cortes activos → huérfano). Se añade al historial de versiones
   extendiendo \`snapshot_json\` de forma **retrocompatible**: los snapshots de F2–F4 son
   un array de cortes; el nuevo formato es \`{ version: 2, cuts, overlays }\`. Restaurar
   restaura cortes y overlays juntos en una transacción.
2. **Anclaje a palabras con respaldo en tiempo.** \`anchor_kind = 'words'\` guarda
   \`anchor_word_start_idx\`/\`anchor_word_end_idx\` **y** \`source_start_ms/source_end_ms\`.
   Si se re-transcribe y los índices ya no existen (o no solapan con el rango
   guardado), se re-resuelve usando el rango de tiempo guardado antes de marcar huérfano
   (skill \`edl-timeline\`). Los overlays con \`anchor_kind = 'time'\` solo usan
   \`source_start_ms\` + duración. Los índices de palabra se validan contra la
   transcripción actual al crear/editar.
3. **Huérfanos: se marcan, nunca se borran.** \`refreshOverlayOrphans(projectId)\` se
   ejecuta en la misma transacción que las mutaciones de cortes y al guardar una nueva
   transcripción: marca \`orphaned = 1, orphan_reason = 'anchor_cut' | 'media_missing' | 'anchor_missing'\`.
   Recalcular tras restaurar/quitar el corte limpia el flag si vuelve a ser visible. La
   UI muestra aviso y ofrece **Reanclar** (elegir nueva ventana) o **Borrar**.
4. **Media de la biblioteca con dedupe y borrado protegido.** \`media_assets\` guarda el
   fichero en \`media/library/<id>/\` con \`sha256 UNIQUE\`: mismo fichero → \`409\` con el
   \`mediaId\` existente (igual que vídeos). Borrar un medio usado por overlays de
   cualquier proyecto → \`409\` con la lista de proyectos/overlays; si no está usado,
   borra fichero y miniatura. Los ficheros de la biblioteca se sirven en solo lectura por
   \`/library/\` (imágenes miniaturas y originales del medio), nunca desde fuera de
   \`media/library\`.
5. **Layouts concretos en 1080×1920.**
   - \`fullscreen\`: el overlay ocupa todo el fotograma (tapa el vídeo base; los
     subtítulos quedan por encima si están activos).
   - \`pip\`: caja arriba a la derecha (36 % de ancho, rect normalizado por defecto
     \`{x:0.58,y:0.06,width:0.36,height:0.30}\`), con \`objectFit: cover\`; también
     admite \`corner\` (\`tl|tr|bl|br\`) como atajo.
   - \`split_top\` / \`split_bottom\`: pantalla partida; el overlay ocupa la mitad superior o
     inferior y el vídeo base se reencuadra en la otra mitad (cada mitad 1080×960,
     \`objectFit: cover\`) mientras el overlay esté activo.
   - \`free\`: rect normalizado \`{x,y,width,height}\` en coordenadas 0–1, arrastrable/
     ajustable en la preview o por campos numéricos.
   Las anotaciones usan siempre layout libre sobre todo el fotograma.
6. **Animaciones y orden de capas.** \`none\`, \`fade\`, \`slide_up\`, \`pop\`, con duración
   \`animationMs\` (por defecto 300 ms) para entrada y salida. Orden de composición:
   vídeo base → overlays de media → anotaciones → subtítulos. El orden entre overlays
   se resuelve por \`z_index\` (empate: orden de creación). Los vídeos overlay se
   reproducen desde su inicio al entrar en su ventana; si la ventana es más larga que
   el clip se puede repetir (\`loop\`) o congelar el último fotograma; por defecto no se
   repite y el clip termina. Audio de clips overlay **no** se mezcla en F4b (solo
   imagen); si se necesita audio de fondo, se usa la música de F4.
7. **Anotaciones vectoriales en SVG.** Formas \`arrow\`, \`circle\`, \`rectangle\`,
   \`underline\`, \`highlight\`; geometría normalizada 0–1 (caja o dos puntos para flecha),
   color, grosor y opacidad de relleno. Se dibujan en un \`<svg viewBox="0 0 1080 1920">\`
   compartido por preview y render; las flechas llevan marcador de punta. Edición con
   formulario y handles simples en la preview (sin librería de dibujo nueva).
8. **Plantilla de export compatible.** \`ExportProps\` gana \`overlays: RenderOverlay[]\`;
   \`buildExportProps()\` los resuelve a tiempo de salida y omite los huérfanos. El
   snapshot de \`exports.params_json\` guarda las definiciones originales y las rutas de
   los medios; el handler del export las pasa al render-worker. Los exports antiguos
   (sin overlays en params) siguen funcionando con \`overlays: []\`. Las imágenes/vídeos
   de overlay se sirven al render por \`http://127.0.0.1:PORT/library/...\` (igual que el
   original en F4).
9. **Medios y miniaturas.** Formatos: imágenes \`png jpg jpeg webp gif\` (sin SVG por
   seguridad), vídeos \`mp4 mov m4v webm\`. Límite 200 MB por medio. La subida valida
   con ffprobe (dimensiones/duración) y genera \`thumb.jpg\` (una imagen redimensionada o
   un fotograma del clip) de forma síncrona con \`FfmpegRunner\` (es rápida, un solo
   fotograma); si falla el thumbnail se rechaza la subida y se limpia el temporal.
   El medio original queda en \`media/library/<id>/asset.<ext>\`.

## Esquema de base de datos (migración `0005_media_overlays.sql`)

```sql
CREATE TABLE media_assets (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  original_name TEXT NOT NULL,
  path          TEXT NOT NULL,            -- media/library/<id>/asset.<ext>
  thumb_path    TEXT NOT NULL,            -- media/library/<id>/thumb.jpg
  mime          TEXT NOT NULL,
  width         INTEGER NOT NULL,
  height        INTEGER NOT NULL,
  duration_ms   INTEGER,                  -- null en imágenes
  size_bytes    INTEGER NOT NULL,
  sha256        TEXT NOT NULL UNIQUE,
  created_at    INTEGER NOT NULL
);

CREATE TABLE edl_overlays (
  id                     TEXT PRIMARY KEY,
  project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind                   TEXT NOT NULL CHECK (kind IN ('image', 'video', 'annotation')),
  media_id               TEXT REFERENCES media_assets(id) ON DELETE RESTRICT,
  label                  TEXT,
  anchor_kind            TEXT NOT NULL CHECK (anchor_kind IN ('words', 'time')),
  anchor_word_start_idx  INTEGER,
  anchor_word_end_idx    INTEGER,
  source_start_ms        INTEGER NOT NULL CHECK (source_start_ms >= 0),
  source_end_ms          INTEGER NOT NULL,
  config_json            TEXT NOT NULL,   -- layout, rect/corner, animación, opacidad, loop, forma, geometría, colores…
  orphaned               INTEGER NOT NULL DEFAULT 0,
  orphan_reason          TEXT,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  CHECK (source_end_ms > source_start_ms),
  CHECK (
    (kind IN ('image', 'video') AND media_id IS NOT NULL) OR
    (kind = 'annotation' AND media_id IS NULL)
  )
);

CREATE INDEX edl_overlays_project ON edl_overlays(project_id, source_start_ms);
CREATE INDEX edl_overlays_media ON edl_overlays(media_id);
```

\`ON DELETE RESTRICT\` impide borrar un medio referenciado (la API además responde 409
con contexto). Los overlays se incluyen en el snapshot de versiones; no se guardan
ventanas de salida.

## Aritmética y contratos en \`packages/shared\`

- \`edl/timeline.ts\`: \`mapRangeToOutput(timeline, sourceInMs, sourceOutMs)\` → rango
  visible en salida (intersección con cada segmento, mínimo/máximo) o \`null\`.
- \`schemas/overlays.ts\`:
  - \`OverlayConfigSchema\` unión discriminada por layout/forma:
    - Media: \`layout\` (\`fullscreen|pip|split_top|split_bottom|free\`), \`rect\` opcional
      \`{x,y,width,height}\` 0–1, \`corner\` opcional, \`opacity\`, \`animation\`,
      \`animationMs\`, \`loop\`, \`zIndex\`.
    - Anotación: \`shape\`, \`geometry\` (\`box\` o \`points\`), \`color\`, \`strokeWidth\`,
      \`fillOpacity\`, \`animation\`, \`animationMs\`, \`zIndex\`.
  - \`OverlayAnchorSchema\`: \`{ anchorKind:'time', sourceStartMs, sourceEndMs }\` o
    \`{ anchorKind:'words', wordStartIdx, wordEndIdx }\`.
  - \`OverlaySchema\` de lectura: campos comunes + \`config\`, \`orphaned\`, \`orphanReason\`,
    \`outputWindow\` opcional (derivado).
  - \`CreateOverlayBodySchema\` / \`UpdateOverlayBodySchema\` (validan layout/forma
    coherentes con \`kind\`).
- \`overlays/resolve.ts\`:
  - \`resolveOverlayWindow({ sourceStartMs, sourceEndMs, timeline })\` → ventana de salida
    o \`null\`.
  - \`computeOverlayState(overlay, timeline, cuts, durationMs)\` → \`{ outputWindow,
    orphaned, orphanReason }\` usando \`isRangeRemoved\` y el respaldo temporal.
  - \`resolveWordAnchor(words, anchor, sourceStartMs, sourceEndMs)\` → rango de origen
    re-resuelto (índices si son válidos y coinciden; si no, rango guardado).
- \`schemas/media.ts\`: \`MediaAssetSchema\`, \`MediaListSchema\`, \`MediaKindSchema\`.
- \`export/props.ts\`: \`RenderOverlay\` y campo \`overlays\` en \`ExportProps\`;
  \`buildExportProps()\` recibe \`overlays\` + \`mediaUrl\` resolver y los mapea a frames de
  salida (recorta al timeline, omite huérfanos).

## Composición Remotion y preview

- \`packages/remotion/src/OverlayLayer.tsx\`: pinta overlays de media y anotaciones:
  - Media: \`<Img>\` para imágenes y \`<OffthreadVideo muted>\` (con \`<Loop>\` si \`loop\`)
    para vídeos, posicionados según layout/rect; split reencuadra el vídeo base con
    \`useCurrentFrame()\` (solo cuando hay un split activo en ese frame).
  - Animaciones: interpolación de opacidad/transform en los primeros y últimos
    \`animationMs\`.
  - Anotaciones: \`<svg viewBox="0 0 1080 1920">\` con formas vectoriales y marcador de
    flecha; opcional trazo animado simple.
- \`VideoComposition.tsx\`: orden base → \`<OverlayLayer>\` → subtítulos; las props siguen
  siendo las de \`ExportProps\` (extendidas), así que \`MonologuePlayer\` y
  \`render-worker\` no duplican nada.
- \`render-worker.ts\`: sin cambios de protocolo; recibe props con overlays desde el
  snapshot del export. El export resuelve URLs \`http://127.0.0.1:PORT/library/...\` y la
  preview usa \`/library/...\` (mismo componente).
- \`apps/web/src/components/overlay-layer-editor.tsx\`: formulario de overlay/anotación
  (elegir medio, layout, rect/corner, animación, opacidad, loop, z-index; forma, color,
  geometría, grosor) con botones de preset de geometría (flecha, círculo, caja). La
  preview del Player muestra el resultado en vivo mientras se edita (borrador local);
  guardar hace \`POST/PATCH\`.

## Servidor

- \`db/media.ts\`, \`db/overlays.ts\`.
- \`services/media.ts\`: ingesta multipart en streaming a \`temp\` (límite 200 MB), SHA-256,
  dedupe, ffprobe, thumbnail con \`FfmpegRunner\`, movimiento a
  \`media/library/<id>/\`, borrado protegido (comprueba referencias en \`edl_overlays\`).
- \`services/overlays.ts\`:
  - \`list(projectId)\` con estado resuelto (\`outputWindow\`, \`orphaned\`, \`orphanReason\`).
  - \`create/update/remove\`: valida ancla (palabras contra transcripción o tiempo dentro
    de la duración), config con zod y coherencia media/kind; transacción + snapshot.
  - \`refresh(projectId)\`: recalcula flags de huérfanos; se llama tras mutaciones de
    cortes, restauración y guardado de transcripción.
  - \`resolveForExport(projectId)\`: ventanas + rutas de medios para el snapshot del export.
- \`services/projects.ts\`: \`detail()\` incluye \`overlays\` con ventanas resueltas; los
  snapshots de versión pasan a \`{ version: 2, cuts, overlays }\` con lectura
  retrocompatible del array legado; \`restore\` restaura ambos; \`ProjectVersion\` añade
  \`overlayCount\`.
- \`services/exports.ts\`: al encolar, \`params_json\` incluye overlays resueltos (con
  rutas de medios); el handler construye las URLs \`/library\` y pasa \`overlays\` a
  \`buildExportProps()\`; los exports sin \`overlays\` en params siguen valiendo.
- \`routes/media.ts\`, \`routes/overlays.ts\`, cambios en \`routes/projects.ts\` y \`app.ts\`:
  handler de media/estáticos \`/library/\` (solo lectura, Range) y registro de rutas.
- \`services/videos.ts\` o \`media-pipeline\`: nada de audio de clips; solo thumbnail.

## API

| Método y ruta | Uso |
|---|---|
| \`GET /api/media\` · \`POST /api/media\` | lista paginada/buscable; subida multipart (imagen o vídeo, 409 si duplicado) |
| \`GET /api/media/:id\` · \`DELETE /api/media/:id\` | detalle; borrar (409 si está en uso en overlays) |
| \`GET /library/<id>/asset.<ext>\` · \`thumb.jpg\` | ficheros de la biblioteca en solo lectura con \`Range\` |
| \`GET /api/projects/:id/overlays\` | overlays y anotaciones con ventana de salida/estado |
| \`POST /api/projects/:id/overlays\` | crea overlay/anotación (ancla tiempo o palabras) |
| \`PATCH/DELETE /api/projects/:id/overlays/:overlayId\` | edita, reancla o borra |
| \`POST /api/projects/:id/cuts\` · \`PATCH/DELETE .../cuts/:cutId\` | (ya existe) refrescan huérfanos y versionan overlays |
| \`POST /api/videos/:id/transcribe\` | (ya existe) al guardar refresca anclas de palabras |
| \`POST /api/projects/:id/exports\` | (ya existe) incluye overlays en el snapshot |

Las mutaciones de overlays devuelven el \`ProjectDetail\` completo (con cortes, timeline,
overlays y versión nueva) igual que las de cortes.

## UI

- Nueva página **Medios** (\`#/media\`, entrada en la nav): subida con progreso, grid con
  miniatura, tipo, dimensiones/duración y tamaño; borrar; estado vacío y error legibles
  sin API.
- Editor → tarjeta **Overlays y anotaciones**:
  - Lista con etiqueta, tipo, ancla (tiempo o palabras), ventana de salida, estado
    huérfano (aviso ámbar + razón) y acciones editar/reanclar/borrar.
  - Formulario de media: medio de la biblioteca (o subir uno nuevo), layout, rect/corner,
    opacidad, animación, loop, z-index; ancla por tiempo (entra/sale en segundos del
    original o «usar posición actual») o por palabras (selects inicio/fin sobre la
    transcripción).
  - Formulario de anotación: forma, color, grosor, relleno, geometría con presets y
    sliders numéricos normalizados, animación.
  - Barras moradas/azules en la timeline con las ventanas de los overlays; clic para
    seleccionar y editar.
  - El reproductor (Proxy/Vista final) pinta los overlays; en Vista final se ven también
    los subtítulos.
- Componentes nuevos: \`apps/web/src/pages/media.tsx\`,
  \`apps/web/src/components/overlay-panel.tsx\` (y subcomponentes de formulario);
  \`apps/web/src/lib/api.ts\` ampliado; \`App.tsx\` con ruta \`#/media\`.

## Ficheros

```
apps/server/drizzle/0005_media_overlays.sql
apps/server/src/db/{media,overlays}.ts
apps/server/src/services/{media,overlays}.ts
apps/server/src/routes/{media,overlays}.ts + cambios en projects.ts / app.ts / exports.ts
apps/web/src/pages/media.tsx
apps/web/src/components/{overlay-panel,overlay-form,annotation-form}.tsx
apps/web/src/pages/project-editor.tsx, App.tsx, lib/api.ts
packages/shared/src/schemas/{media,overlays}.ts
packages/shared/src/overlays/resolve.ts
packages/shared/src/export/props.ts
packages/shared/src/edl/timeline.ts                mapRangeToOutput
packages/shared/test/{overlays,media}.test.ts
packages/remotion/src/{OverlayLayer,AnnotationLayer,VideoComposition}.tsx
packages/remotion/src/{Root,render-worker}.ts       props extendidas
apps/server/test/{media,overlays,exports-overlays}.test.ts
docs/{architecture,plan-f4b,troubleshooting}.md, AGENTS.md, README.md, .agents/skills/edl-timeline
```

## Pruebas

- **Unitarias (toolbox)**
  - \`mapRangeToOutput\`: rango dentro de un segmento, a caballo de un corte, fuera del
    vídeo, rango entero en corte → \`null\`.
  - \`computeOverlayState\`: visible, parcialmente cortado, huérfano por corte, se
    desmarca al reactivar/restaurar; ancla a palabras con índices válidos, tras
    re-transcribir con índices obsoletos → usa el rango guardado, sin palabra → huérfano.
  - \`buildExportProps\` con overlays: windows en frames, orden por \`zIndex\`, omisión de
    huérfanos y \`overlays: []\` por defecto.
  - Schemas de overlay/anotación: layouts, rect 0–1, formas, coherencia kind/media.
  - \`MediaService\` con fakes: extensión inválida, duplicado 409, ffprobe sin
    dimensiones, thumbnail fallido limpia temporal, borrado bloqueado 409 si está en uso.
  - \`OverlayService\`: crear con ancla tiempo/palabras, editar, borrar, snapshot y
    restauración conjunta con cortes, historial retrocompatible con versiones F2–F4.
  - Export encolado con overlays: \`params_json\` los guarda; handler falso comprueba que
    llegan a las props del render-worker.
- **Integración real (GPU/Chrome, datos locales)**
  - Subir una imagen (PNG 1080×1920 sintética) y un clip corto de vídeo; miniatura y
    ffprobe correctos; duplicado 409; borrar en uso 409.
  - Proyecto con un corte y overlays: \`pip\`, \`split_top\`, \`free\` y una anotación
    (flecha) anclada a palabras; export y extraer fotogramas dentro y fuera de cada
    ventana: el overlay aparece en su layout y ventana; la anotación se ve; subtítulos
    siguen encima.
  - Overlay que cae entero en el corte → huérfano en UI/API y omitido en render; al
    desactivar el corte deja de ser huérfano; restaurar versión anterior restaura los
    overlays.
  - Re-transcribir no rompe overlays anclados a palabras (re-resuelve por tiempo).
  - Vídeo base reencuadrado en \`split_top\` (fotograma muestra el vídeo en la mitad
    inferior y el overlay en la superior).
  - Duración del export sigue = \`timeline.outputDurationMs\` ±1 frame y loudness −14 ±1.
- **Manual**: \`make dev\`, subir medios, añadir overlays, verlos en la preview,
  exportar, reproducir y recargar la página; editor utilizable con la API caída.

## Riesgos

1. **Rendimiento de Remotion** con varios vídeos overlay simultáneos: Chrome por
   defecto \`concurrency=2\`; se probará con 2–3 overlays. Si hace falta, se limita el
   número o se avisa en la UI.
2. **Rutas de medios en el snapshot del export**: si el medio se borrara tras encolar
   (hoy 409 lo impide), el export debe fallar con error claro y limpiar temporales.
   Para exports ya terminados no se necesita el medio.
3. **Split layouts y subtítulos**: el reencuadre del vídeo base solo aplica al vídeo,
   no a subtítulos/overlays; comprobar que las posiciones no tapan los subtítulos en
   \`pip\` por defecto (zona superior) y que \`split_bottom\` deja ver los subtítulos.
4. **Coordenadas normalizadas**: cualquier cambio de 1080×1920 debe pasar por
   \`buildExportProps\`; prohibido tratar píxeles fijos en la UI y en Remotion de forma
   distinta.
5. **Transcripción re-generada**: los índices de palabras cambian; el respaldo temporal
   evita huérfanos falsos, pero reanclar palabras antes de re-transcribir puede cambiar
   el texto mostrado; se avisa en la UI.
6. **Tamaño y red**: la biblioteca crece; miniaturas y listado paginado; se documenta el
   límite de 200 MB y que todo vive en \`DATA_DIR/media/library\`.

## Pregunta abierta

¿Se incluye el audio de los clips overlay (vídeos con sonido) en el export mezclándolo con
la cadena de F4, o se mantiene solo imagen y el audio de fondo sigue siendo la música de
F4?

---

## Resultado (cerrado)

Implementado y verificado con la imagen real (Chrome Headless Shell, NVENC):

- **Biblioteca**: subida de una imagen PNG 1080×1920 y un clip MP4 de 2 s; miniatura,
  metadatos y rutas `media/library/<id>`; duplicado → `409` con `mediaId`; extensión
  inválida → `400`; borrar un medio usado → `409` ("usado en 3 overlays").
- **Overlays y anotaciones**: creados por API y visibles en el editor: `pip` (imagen,
  0–3000 ms de origen), `split_top` (clip con `loop` en 7300–9800 ms, ventana de salida
  3540–6040 ms), `free` (rect 0.5/0.42/0.4/0.3 en 9800–12000), flecha anclada a palabras
  0–2 (0–1660 ms) y un overlay dentro del corte (4500–5500) marcado **huérfano
  `anchor_cut`** y omitido en el render.
- **Ciclo de vida del huérfano**: desactivar el corte lo desmarca y su ventana vuelve a
  4500–5500; reactivarlo lo vuelve a marcar; `PATCH` del ancla lo reancla (12000–13000 →
  salida 8240–9240) y deja de ser huérfano; borrarlo no toca las versiones anteriores.
- **Historial**: cada mutación guarda `{version:2,cuts,overlays}`; `overlayCount` visible
  en las versiones; restaurar restaura cortes + overlays; un snapshot legado (array de
  cortes) se restaura como cortes sin overlays (probado por test).
- **Export real**: 13 240 ms de timeline → **13 233 ms** (7 ms, 0,2 frame), 2 558 298
  bytes, 1080×1920 30 fps, H.264/AAC 48 kHz, `h264_nvenc`, loudness **−14,28 LUFS**.
  Fotogramas: 1,0 s = `pip` naranja + flecha + subtítulos; 4,5 s = clip `testsrc2` en la
  mitad superior con el vídeo base reencuadrado abajo y subtítulos; 6,8 s = caja libre
  naranja; 8,6 s = sin overlays, solo base + subtítulos.
- **UI**: página `#/media` con grid y miniaturas; tarjeta Overlays y anotaciones en el
  editor (lista con ventanas/estado, formularios de media y anotación, barra morada en la
  timeline); capturas revisadas con Chrome headless.

**Tests**: 131 en TypeScript (54 shared + 77 server; 22 nuevos de medios/overlays) + 12
pytest. `make typecheck` y `make test` en verde. Los datos sintéticos se borraron; la
biblioteca queda como estaba (`mono.mp4`, sin medios).
