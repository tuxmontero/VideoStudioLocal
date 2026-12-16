---
name: job-control
description: Cola de trabajos en SQLite, progreso real con -progress pipe:1, pausa/reanudar/cancelar por grupo de procesos y recuperación tras reinicio. Úsala al tocar exports, proxies, transcripciones o renders.
---

# Sistema de trabajos

## Estados

`queued → running → (paused) → completed | failed | cancelled | interrupted`

Al arrancar el servidor, cualquier `running` **y cualquier `paused`** pasa a `interrupted`: el proceso ya no existe, así que no hay nada que reanudar. La opción de reintentar la decide la persona usuaria.

## Progreso real

```bash
ffmpeg -hide_banner -nostats -progress pipe:1 -i entrada.mp4 ...
```

Lee de stdout pares `clave=valor`; `out_time_us` (o `out_time_ms`) dividido por la duración esperada de la EDL da el %. También llegan `speed=`, `fps=` y `progress=end`.

- No uses `-stats` ni parsees stderr para el porcentaje.
- El % se calcula sobre la duración **de la EDL**, no la del original.
- Durante una pausa la ETA se congela y el carril sigue contando como ocupado.

## Señales

- Cada FFmpeg se lanza con `detached: true`, en su propio grupo de procesos.
- Pausa: `SIGSTOP` al grupo (`process.kill(-pid, 'SIGSTOP')`).
- Reanudar: `SIGCONT`.
- Cancelar: si estaba pausado, **primero `SIGCONT`** (un proceso detenido no atiende `SIGTERM`), luego `SIGTERM` al grupo; si a los 3 s sigue vivo, `SIGKILL`; después limpieza de temporales.
- Pausar un job `queued` no toca ningún proceso: se salta el despacho y al reanudar vuelve a `queued`.
- `export_video` es pausable: cambia entre proceso hijo de Remotion y FFmpeg dentro del mismo job; cada etapa registra sus controles con `registerProcess`.
- `init: true` en compose evita zombis y propaga señales correctamente.

## Carriles

- Un job pausado que ya tenía proceso sigue ocupando su carril, su sesión de encoder y su VRAM: el planificador lo cuenta como ocupado hasta que termine o se cancele.
- Si un job pausado supera X minutos, la UI avisa.
- Si NVENC falla con `OpenEncodeSessionEx failed`, el job se reintenta en el siguiente carril libre (QSV/CPU).

## Logs

- stderr de FFmpeg a `/data/temp/jobs/<jobId>.log` (o `log_path` en la fila del job).
- La UI muestra las últimas N líneas por HTTP; no se manda todo por WebSocket.

## Lo que comparten todos los jobs

Proxies, silencios, audio, transcripción, render de Remotion y exports usan la MISMA cola y los mismos controles.

## Tests obligatorios

- Parser de progreso con salidas reales de FFmpeg (incluye `progress=end` y `speed=N/A`).
- Cálculo de ETA con velocidad variable.
- Transición de estados, incluido `interrupted` al reiniciar.
- Cancelación: el proceso muere y los temporales desaparecen.

## Errores típicos

- `SIGSTOP` al PID en vez del grupo: FFmpeg sigue escribiendo desde un hijo.
- Parsear `time=` en lugar de `out_time_us`.
- Dejar el `paused` contando progreso y falsear la ETA.
- Reanudar un job cuyo proceso ya no existe: comprueba `kill(pid, 0)` antes.