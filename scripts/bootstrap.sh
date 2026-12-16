#!/usr/bin/env bash
# Crea .env (si falta) y la estructura de datos en el host con los permisos correctos.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PUID_NOW="$(id -u)"
PGID_NOW="$(id -g)"
DEFAULT_DATA_DIR="$HOME/VideoStudio"

if [ ! -f .env ]; then
  if [ ! -f .env.example ]; then
    echo "ERROR: falta .env.example" >&2
    exit 1
  fi
  DATA_DIR_VALUE="$DEFAULT_DATA_DIR"
  RENDER_GID_VALUE="$(getent group render | cut -d: -f3 || true)"
  RENDER_GID_VALUE="${RENDER_GID_VALUE:-992}"

  sed -e "s|^DATA_DIR=.*|DATA_DIR=${DATA_DIR_VALUE}|" \
      -e "s|^PUID=.*|PUID=${PUID_NOW}|" \
      -e "s|^PGID=.*|PGID=${PGID_NOW}|" \
      -e "s|^RENDER_GID=.*|RENDER_GID=${RENDER_GID_VALUE}|" \
      .env.example > .env
  echo "✔ .env creado (DATA_DIR=${DATA_DIR_VALUE}, PUID=${PUID_NOW}, PGID=${PGID_NOW}, RENDER_GID=${RENDER_GID_VALUE})"
else
  echo "✔ .env ya existe, no se toca"
fi

DATA_DIR="$(grep -E '^DATA_DIR=' .env | cut -d= -f2-)"
case "$DATA_DIR" in
  "~"*) DATA_DIR="${DATA_DIR/#\~/$HOME}" ;;
esac

for d in uploads media proxies temp exports db watch backups; do
  mkdir -p "$DATA_DIR/$d"
done

echo "✔ Estructura de datos lista en $DATA_DIR"
echo "  Siguiente paso:  make host-check  &&  make up"