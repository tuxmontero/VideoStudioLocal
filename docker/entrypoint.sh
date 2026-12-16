#!/usr/bin/env bash
# Prepara las carpetas de /data y arranca la API. Sin privilegios de root.
set -euo pipefail

DATA_DIR="${DATA_DIR:-/data}"
for d in uploads media proxies temp exports db watch backups; do
  mkdir -p "${DATA_DIR}/${d}"
done

# Aviso temprano (no bloqueante) si el binario de FFmpeg no está donde se espera.
if [ ! -x "${FFMPEG_PATH:-/usr/bin/ffmpeg}" ]; then
  echo "[entrypoint] AVISO: FFMPEG_PATH no apunta a un binario ejecutable: ${FFMPEG_PATH:-}" >&2
fi

exec node /app/dist/index.js