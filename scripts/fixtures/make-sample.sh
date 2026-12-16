#!/usr/bin/env bash
# ============================================================================
# make-sample.sh — genera un vídeo vertical de prueba (no se versiona).
#   scripts/fixtures/make-sample.sh [salida.mp4] [segundos]
# Necesita FFmpeg; en este repo se ejecuta DENTRO de un contenedor:
#   docker compose run --rm --entrypoint bash app /usr/local/bin/... 
#   docker run --rm -v "$PWD/tests/fixtures:/out" --entrypoint bash \
#     videostudio/app:dev -lc 'ffmpeg -f lavfi ...'
# ============================================================================
set -euo pipefail

OUT="${1:-sample-1080x1920.mp4}"
SECONDS_TOTAL="${2:-10}"

exec ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=size=1080x1920:rate=30:duration=${SECONDS_TOTAL}" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=${SECONDS_TOTAL}" \
  -c:v libx264 -preset veryfast -pix_fmt yuv420p -crf 20 \
  -c:a aac -b:a 128k -movflags +faststart \
  -shortest "${OUT}"