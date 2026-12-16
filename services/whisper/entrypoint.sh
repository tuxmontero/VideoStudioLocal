#!/usr/bin/env bash
# El volumen de modelos puede nacer propiedad de root: se ajusta y se baja a PUID.
set -euo pipefail

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

mkdir -p /models/hf /models/cache /models/whisper
chown -R "${PUID}:${PGID}" /models

exec gosu "${PUID}:${PGID}" /opt/venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000