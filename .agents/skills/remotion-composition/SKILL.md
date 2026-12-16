---
name: remotion-composition
description: Composición 9:16 de Video Studio en Remotion (subtítulos, overlays, layouts, anotaciones) y su render dentro de Docker. Úsala al tocar packages/remotion o el render final.
---

# Composición Remotion

## Contrato de la composición

- `packages/remotion/src/Root.tsx` registra `VerticalMonologue`.
- 1080×1920, 30 fps. El tamaño y el fps NO se negocian: Instagram/TikTok/Shorts ya están normalizados.
- La duración se calcula con `calculateMetadata` a partir de la EDL (`deriveTimeline`), nunca hardcodeada.
- Props: segmentos de origen, subtítulos por palabra/frase, overlays con layout y anotaciones, estilo de subtítulo, logo/gancho/barra de progreso opcionales.

## Paridad preview ↔ render

- La previsualización usa `@remotion/player` con las MISMAS props que el render.
- Prohibido duplicar estilos "solo para preview": un cambio de estilo va en el componente compartido.
- El render usa `@remotion/renderer` en el contenedor `app` (Chrome headless instalado en la imagen).

## Render en Docker

- El contenedor ya trae las dependencias de Chrome (`docker/app.Dockerfile`).
- `shm_size: 1gb` en compose: sin eso Chrome muere en renders largos.
- `--concurrency` moderada (2–4) en una máquina de 22 hilos con GPU ocupada.
- El render es un **job** (ver skill `job-control`): progreso, pausa y cancelación.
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