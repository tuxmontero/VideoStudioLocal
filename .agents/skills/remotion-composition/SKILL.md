---
name: remotion-composition
description: Composición 9:16 de Video Studio en Remotion (subtítulos, overlays, layouts, anotaciones) y su render dentro de Docker. Úsala al tocar packages/remotion o el render final.
---

# Composición Remotion

## Contrato de la composición

- `packages/remotion/src/entry.ts` registra `Root.tsx`, que da de alta `VerticalMonologue`.
- 1080×1920, 30 fps. El tamaño y el fps NO se negocian: Instagram/TikTok/Shorts ya están normalizados.
- La duración se calcula con `calculateMetadata` a partir de `props.durationInFrames`, derivada de la EDL por `buildExportProps()`; nunca se hardcodea.
- Props (`ExportProps` en `packages/shared/src/export/props.ts`): `segments` (src, sourceStartFrame, durationInFrames, fromFrame), `captions` (cues en tiempo de salida), `style` (`SubtitleStyle`; animaciones `word|phrase|none|pop|bounce|karaoke`), `subtitlesEnabled`, `background`, `muted`, `overlays` (`RenderOverlay[]`), `advanced` (`RenderAdvanced`: transición fade en frames, marca de agua, barra de progreso y tarjeta de gancho; se construye con `buildExportProps({ advanced, watermarkMediaPath, mediaBaseUrl })`).
- Orden de capas: vídeo base (`SegmentPlayer` con opacity por frame cuando `transition=fade`) → `OverlayLayer` → `BrandingLayer` (marca/barra/gancho) → `CaptionOverlay`. Con `split_top`/`split_bottom` activo, `VideoComposition` reencuadra el vídeo base en la mitad opuesta.
- La transición fade NO cambia la duración: la opacidad baja a negro en los bordes del segmento y el audio aplica `afade` in/out por tramo en `buildAudioGraph` (duración acotada a la mitad del segmento).
- Las URLs de medios de overlay son `/library/...` en preview y `http://127.0.0.1:<puerto>/library/...` en render (`/original/...` para el vídeo base). Los vídeos overlay van `muted` y el audio solo está en la pista mezclada por FFmpeg.

## Paridad preview ↔ render

- La preview usa `MonologuePlayer` (`@remotion/player`) con las MISMAS props que produce `buildExportProps()`.
- Prohibido duplicar estilos "solo para preview": un cambio de estilo va en `CaptionOverlay` / `VideoComposition`.
- El render usa `@remotion/renderer` en un proceso hijo (`src/render-worker.ts`) lanzado por el servidor; escribe NDJSON de progreso por stdout.

## Render en Docker

- `docker/app.Dockerfile` compila `@videostudio/remotion`, despliega el paquete con el servidor y descarga **Chrome Headless Shell** con `remotion browser ensure` a `/app/node_modules/.remotion` (Remotion lo busca desde `cwd=/app`). Incluye `fonts-inter`.
- `shm_size: 1gb` en compose: sin eso Chrome muere en renders largos.
- `concurrency` moderada (2) en una máquina de 22 hilos con GPU ocupada.
- El render es un **job** (`export_video`): el proceso hijo va en su grupo (`detached`) para que `SIGSTOP`/`SIGTERM` funcionen con pausa y cancelación.
- Etapas del export: Remotion → ProRes HQ temporal (`temp/exports/<id>/video.mov`) → cadena de audio FFmpeg → encode final con el carril del planificador (NVENC preferido) → `exports/<id>.mp4` con `+faststart`.
- Para renders de prueba manuales dentro del contenedor: `remotion render src/entry.ts VerticalMonologue` no está instalado en runtime; usar `make test`/el job real o el contenedor `toolbox`.
- Si Remotion falla, el fallback es `filter_complex` con `overlay` + `enable='between(t,a,b)'` (sin anotaciones animadas).

## Fallback FFmpeg (overlays simples)

```bash
ffmpeg -i base.mp4 -loop 1 -i overlay.png -filter_complex \
  "[0:v][1:v]overlay=x=W-w-40:y=40:enable='between(t,12.5,16.5)'[v]" \
  -map "[v]" -map 0:a -c:v h264_nvenc -preset p5 -tune hq -rc vbr -cq 23 -c:a aac -b:a 192k out.mp4
```

## Licencia

Remotion es gratuita para uso individual y organizaciones de hasta 3 personas. Documentado en README. No se compra nada automáticamente (ver skill `remotion-license`).

## Checklist antes de dar por bueno un cambio

1. `pnpm --filter @videostudio/remotion typecheck`.
2. Render de 5 s del fixture y `ffprobe` (1080×1920, 30 fps, códec esperado).
3. Extraer 2 fotogramas y comprobar que el overlay aparece dentro de su ventana.
4. Comprobar que la duración del render coincide con `timeline.outputDurationMs` ± 1 frame.