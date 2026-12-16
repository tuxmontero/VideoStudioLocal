#!/usr/bin/env bash
# ============================================================================
# host-check.sh — verifica el host Linux antes de levantar Video Studio.
# Solo lectura: no instala ni cambia nada. Sale con 1 si falta algo crítico.
# ============================================================================
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FAIL=0
WARN=0

if [ -t 1 ]; then
  C_OK=$'\033[32m'; C_WARN=$'\033[33m'; C_ERR=$'\033[31m'; C_DIM=$'\033[2m'; C_RST=$'\033[0m'
else
  C_OK=""; C_WARN=""; C_ERR=""; C_DIM=""; C_RST=""
fi

ok()   { printf '%s✔%s %s\n' "$C_OK" "$C_RST" "$*"; }
warn() { printf '%s▲%s %s\n' "$C_WARN" "$C_RST" "$*"; WARN=$((WARN+1)); }
err()  { printf '%s✖%s %s\n' "$C_ERR" "$C_RST" "$*"; FAIL=$((FAIL+1)); }
info() { printf '   %s\n' "$*"; }
fix()  { printf '   %s→ %s%s\n' "$C_DIM" "$*" "$C_RST"; }
sec()  { printf '\n%s\n' "── $* ──────────────────────────────────────────────"; }

sec "Sistema"
if [ "$(uname -s)" = "Linux" ]; then
  ok "Linux $(uname -r) — $(. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME:-?}")"
else
  err "Este proyecto solo soporta Linux (detectado: $(uname -s))."
fi
if [ "$(uname -m)" = "x86_64" ]; then
  ok "Arquitectura x86_64"
else
  warn "Arquitectura $(uname -m): las imágenes se construyen para x86_64."
fi

sec "Docker"
if command -v docker >/dev/null 2>&1; then
  ok "docker $(docker --version | awk '{print $3}' | tr -d ,)"
  if docker info >/dev/null 2>&1; then
    ok "Daemon accesible"
  else
    err "No se puede hablar con el daemon de Docker."
    fix "¿Está arrancado?  sudo systemctl enable --now docker"
    fix "¿Tu usuario está en el grupo docker?  sudo usermod -aG docker $USER && newgrp docker"
  fi
  if docker compose version >/dev/null 2>&1; then
    ok "Compose $(docker compose version --short 2>/dev/null || echo '?')"
  else
    err "Falta el plugin Compose v2 (`docker compose`)."
    fix "sudo apt install docker-compose-v2   (o el paquete de tu distro)"
  fi
else
  err "Docker no está instalado."
  fix "https://docs.docker.com/engine/install/ubuntu/"
fi

sec "GPU NVIDIA"
if command -v nvidia-smi >/dev/null 2>&1; then
  if gpu_line="$(nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader 2>/dev/null)" && [ -n "$gpu_line" ]; then
    while IFS= read -r line; do ok "GPU: $line"; done <<<"$gpu_line"
  else
    err "nvidia-smi no responde (driver NVIDIA no cargado)."
    fix "lsmod | grep nvidia ; sudo dmesg | grep -i nvidia | tail -20"
  fi
else
  warn "nvidia-smi no encontrado: sin NVENC/NVDEC. El proyecto funcionará solo con Intel/CPU."
  fix "Instala el driver propietario:  sudo ubuntu-drivers install"
fi

sec "NVIDIA Container Toolkit"
if command -v nvidia-ctk >/dev/null 2>&1; then
  ok "nvidia-ctk $(nvidia-ctk --version 2>/dev/null | head -1 | awk '{print $NF}')"
else
  warn "nvidia-ctk no está instalado (la GPU no se verá dentro de los contenedores)."
  fix "sudo apt-get install -y nvidia-container-toolkit"
  fix "sudo nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker"
fi
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  probe_log="$(mktemp)"
  if timeout 120 docker run --rm --gpus all ubuntu:24.04 nvidia-smi -L >"$probe_log" 2>&1; then
    ok "GPU visible dentro de un contenedor: $(head -1 "$probe_log")"
  else
    err "Un contenedor con --gpus all no ve la GPU."
    fix "sudo nvidia-ctk runtime configure --runtime=docker && sudo systemctl restart docker"
    fix "Comprueba que /etc/docker/daemon.json incluya el runtime nvidia y reinicia Docker."
    fix "Si usas CDI:  sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml"
    info "Salida del intento:"
    sed -n '1,3p' "$probe_log" | sed 's/^/     /'
  fi
  rm -f "$probe_log"
fi

sec "GPU Intel (/dev/dri)"
if compgen -G "/dev/dri/renderD*" >/dev/null; then
  for node in /dev/dri/renderD*; do
    drv="desconocido"
    if command -v vainfo >/dev/null 2>&1; then
      drv="$(vainfo --display drm --device "$node" 2>/dev/null | grep -oiE 'Intel iHD driver|Intel i965 driver|Mesa Gallium' | head -1)"
      drv="${drv:-sin driver VAAPI}"
    fi
    ok "$node ($(stat -c '%G:%a' "$node")) — $drv"
  done
  render_gid="$(stat -c '%g' "$(compgen -G "/dev/dri/renderD*" | head -1)")"
  render_name="$(getent group "$render_gid" | cut -d: -f1)"
  ok "GID de render: $render_gid${render_name:+ ($render_name)} → RENDER_GID=$render_gid en .env"
  if id -nG "$USER" | tr ' ' '\n' | grep -qx "${render_name:-render}"; then
    ok "El usuario $USER pertenece al grupo ${render_name:-render}"
  else
    warn "El usuario $USER NO está en el grupo ${render_name:-render} (los contenedores lo reciben vía group_add; solo afecta a pruebas manuales en el host)."
    fix "sudo usermod -aG ${render_name:-render} $USER   # requiere cerrar sesión"
  fi
  if ! command -v vainfo >/dev/null 2>&1; then
    warn "vainfo no está en el host (dentro del contenedor sí está)."
    fix "sudo apt install vainfo intel-gpu-tools"
  fi
else
  warn "No hay nodos /dev/dri/renderD*: sin Quick Sync/VAAPI. Quedará NVENC o CPU."
fi

sec "Datos"
DATA_DIR="$(grep -E '^DATA_DIR=' "$ROOT_DIR/.env" 2>/dev/null | cut -d= -f2- || true)"
DATA_DIR="${DATA_DIR:-$HOME/VideoStudio}"
if [ -d "$DATA_DIR" ]; then
  ok "DATA_DIR existe: $DATA_DIR"
else
  warn "DATA_DIR no existe todavía: $DATA_DIR"
  fix "make bootstrap   # lo crea con las subcarpetas"
fi
avail_gb="$(df -BG --output=avail "$(dirname "$DATA_DIR")" 2>/dev/null | tail -1 | tr -dc '0-9')"
if [ -n "${avail_gb:-}" ]; then
  if [ "$avail_gb" -lt 50 ]; then
    warn "Solo ${avail_gb} GB libres en $(dirname "$DATA_DIR"): los proxies y exports ocupan mucho."
  else
    ok "${avail_gb} GB libres en $(dirname "$DATA_DIR")"
  fi
fi

sec "Entorno del proyecto"
if [ -f "$ROOT_DIR/.env" ]; then
  ok ".env presente"
else
  warn ".env no existe"
  fix "make bootstrap"
fi
uid_now="$(id -u)"; gid_now="$(id -g)"
ok "PUID=$uid_now PGID=$gid_now (deben coincidir con .env)"

printf '\n'
if [ "$FAIL" -gt 0 ]; then
  printf '%s✖ %d problema(s) crítico(s), %d aviso(s).%s\n' "$C_ERR" "$FAIL" "$WARN" "$C_RST"
  exit 1
elif [ "$WARN" -gt 0 ]; then
  printf '%s▲ Todo lo crítico está listo, con %d aviso(s).%s\n' "$C_WARN" "$WARN" "$C_RST"
  exit 0
else
  printf '%s✔ Host listo.%s\n' "$C_OK" "$C_RST"
fi