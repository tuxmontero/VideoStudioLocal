---
name: gpu-ffmpeg-docker
description: Detección y uso de NVENC, QSV y VAAPI dentro de los contenedores de Video Studio; capability video, /dev/dri + RENDER_GID, planificador de carriles, calidad por encoder y diagnóstico de fallos. Úsala al tocar el pipeline de vídeo, el planificador o el panel Hardware.
---

# GPU + FFmpeg en Docker

## Dónde está cada cosa en este repo

- Imagen: `docker/app.Dockerfile` (Ubuntu 24.04, FFmpeg del propio Ubuntu: trae NVENC, QSV/oneVPL y VAAPI; `intel-media-va-driver-non-free` + `libvpl2` + `libmfx-gen1.2`).
- Diagnóstico real: `scripts/gpu-probe.sh` → `make check-gpu`.
- Composición GPU en `compose.yaml` (`x-gpu-nvidia` + `devices: /dev/dri` + `group_add: RENDER_GID`).
- Planificador: `apps/server/src/services/encoder-plan.ts` (F1). Carriles en `packages/shared/src/constants.ts`.

## Reglas que no se negocian

1. `NVIDIA_DRIVER_CAPABILITIES` DEBE incluir `video`. Sin eso, FFmpeg no ve `libnvidia-encode.so` y NVENC falla aunque `nvidia-smi` funcione.
2. Nunca asumas que el nodo Intel es `/dev/dri/renderD128`. Enumera `/dev/dri/renderD*` y elige el que `vainfo` reporte con driver **iHD**.
3. QSV (oneVPL) solo en Intel Gen 12+. En generaciones anteriores usa VAAPI. En este equipo (Meteor Lake) QSV puede fallar con `Function not implemented` según la versión del driver iHD: si `make check-gpu` lo confirma, usa el carril VAAPI sobre el MISMO nodo `renderD*`. No lo des por roto sin probar VAAPI.
4. Cada prueba de encoder es una codificación REAL de 1 s a `-f null -`, nunca `ffmpeg -encoders` a secas.
5. Los frames no se quedan en memoria de GPU durante un concat: decode HW si ayuda, filtros `trim/atrim/concat` en CPU y encode en GPU.
6. El nodo NVIDIA (`renderD128` en este host) NO tiene VAAPI: `vainfo` falla ahí. Identifica el nodo Intel con `vainfo` (driver iHD), no por número.
7. El planificador DEBE pasar el nodo del sondeo (`HardwareEncoder.device`) a
   `-vaapi_device` / `-init_hw_device`. Si se omite, FFmpeg recibe `-vaapi_device ''` y
   devuelve `Failed to set value '' for option 'vaapi_device'` + código 251. Hay test de
   regresión en `apps/server/test/encoder-plan.test.ts`.
8. Que el sondeo de 1 s falle no siempre coincide con el error de un encode real: QSV en
   este equipo falla igual (`Function not implemented` en el probe y
   `Error while opening encoder` a tamaño completo). Confía en el sondeo, pero si el
   planificador elige un carril que luego falla, mira el `error` guardado en `jobs`.

## Comandos

```bash
make check-gpu                                  # detección completa dentro del contenedor
make host-check                                 # driver, toolkit, /dev/dri en el host
docker compose run --rm --entrypoint /usr/local/bin/gpu-probe.sh app --json
docker compose exec app nvidia-smi --query-gpu=utilization.encoder,memory.used --format=csv
```

## Cómo se detecta cada carril

```bash
# NVIDIA: encode real
ffmpeg -f lavfi -i testsrc2=size=1280x720:rate=30:duration=1 \
  -c:v h264_nvenc -preset p5 -tune hq -rc vbr -cq 23 -f null -

# NVIDIA: decode HW
ffmpeg -hwaccel cuda -hwaccel_output_format cuda -i muestra.mp4 -f null -

# Intel QSV sobre un nodo concreto
ffmpeg -init_hw_device qsv=hw:/dev/dri/renderD129 -filter_hw_device hw \
  -f lavfi -i testsrc2=size=1280x720:rate=30:duration=1 \
  -vf format=nv12,hwupload=extra_hw_frames=64 -c:v h264_qsv -preset medium -global_quality 23 -f null -

# Intel VAAPI (alternativa)
ffmpeg -vaapi_device /dev/dri/renderD129 -f lavfi -i testsrc2=size=1280x720:rate=30:duration=1 \
  -vf format=nv12,hwupload -c:v h264_vaapi -global_quality 23 -f null -
```

## Carriles y calidad

| Carril | Concurrencia | Uso | Flags |
|---|---|---|---|
| `nvenc` | 2 | exports finales | `-preset p5 -tune hq -rc vbr -cq 23` |
| `qsv` | 1 | proxies, previews, paralelo | `-preset medium -global_quality 23` |
| `vaapi` | 1 | Intel antiguo | `-global_quality 23` |
| `cpu` | 1 | fallback siempre disponible | `-preset medium -crf 20` |

Audio siempre AAC 192k y `-movflags +faststart`.

## Errores típicos y causa

- `OpenEncodeSessionEx failed: out of memory` / `No capable devices found` → límite de sesiones NVENC. Reintenta en el siguiente carril libre; no subas la concurrencia de 2 sin medir.
- `Cannot load libnvidia-encode.so.1` → falta la capability `video` en el contenedor.
- `Device creation failed: -19` o `No device available for decoder` → nodo `/dev/dri` incorrecto o GID sin permiso (`RENDER_GID`).
- `Error initializing an internal MFX session: unsupported` en QSV → CPU anterior a Gen 12: usa VAAPI.
- `Function not implemented` con `-hwaccel cuda` → decodificador sin soporte para ese códec; cae a CPU.
- `ldd: ... not found` tras copiar FFmpeg → falta una librería en el runtime; el build falla a propósito, añádela al `apt-get install`.

## Al terminar

- `make check-gpu` con resultado 0 fallos en el carril que tocaste.
- Si cambias flags de calidad, compara tamaño y calidad con el mismo clip, no "a ojo".