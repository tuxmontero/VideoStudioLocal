#!/usr/bin/env bash
# Modo desarrollo: recarga del servidor con tsx watch (bind mount en /repo).
set -euo pipefail
cd /repo
if [ ! -d node_modules ]; then
  echo "[dev] instalando dependencias…"
  pnpm install --prefer-offline
fi
# El servidor importa @videostudio/shared desde dist: se compila antes de arrancar.
pnpm --filter @videostudio/shared build
exec pnpm --filter @videostudio/server dev