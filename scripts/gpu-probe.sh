#!/usr/bin/env bash
# ============================================================================
# gpu-probe.sh — detección REAL de encoders/decoders dentro del contenedor.
#   gpu-probe.sh          resumen legible
#   gpu-probe.sh --json   NDJSON (una línea por prueba) + resumen final
# Codifica 1 s de testsrc2 a -f null -: si falla, el encoder no sirve.
# ============================================================================
set -uo pipefail

FFMPEG="${FFMPEG_PATH:-/usr/bin/ffmpeg}"
FFPROBE="${FFPROBE_PATH:-/usr/bin/ffprobe}"
JSON=0
[ "${1:-}" = "--json" ] && JSON=1

L_LABEL=(); L_STATUS=(); L_ERROR=(); L_DETAIL=()
START_TS="$(date +%s)"

say()  { [ "$JSON" = 1 ] || printf '%s\n' "$*"; }
okln() { [ "$JSON" = 1 ] || printf '\033[32m✔\033[0m %s\n' "$*"; }
noln() { [ "$JSON" = 1 ] || printf '\033[31m✖\033[0m %s\n' "$*"; }
dim()  { [ "$JSON" = 1 ] || printf '   \033[2m%s\033[0m\n' "$*"; }

# Escapa una cadena para JSON (comillas, barras y saltos de línea)
json_escape() {
  printf '%s' "$1" | tr -d '\000-\010\013\014\016-\037' | sed 's/\\/\\\\/g; s/"/\\"/g' | tr '\n' ' ' | cut -c1-500
}

emit() { # label status error
  L_LABEL+=("$1"); L_STATUS+=("$2"); L_ERROR+=("$3")
  if [ "$JSON" = 1 ]; then
    printf '{"label":"%s","status":"%s","error":"%s"}\n' \
      "$(json_escape "$1")" "$2" "$(json_escape "$3")"
  fi
}

probe() { # <label> <args...>
  local label="$1"; shift
  local log; log="$(mktemp)"
  if timeout 90 "$FFMPEG" -hide_banner -nostdin -loglevel error "$@" -f null - >/dev/null 2>"$log"; then
    emit "$label" "ok" ""
    okln "$label"
  else
    local e; e="$(tail -n 3 "$log" | tr '\n' ' ' | cut -c1-400)"
    emit "$label" "fail" "$e"
    noln "$label"
    dim "$e"
  fi
  rm -f "$log"
}

ffmpeg -hide_banner -version 2>/dev/null | head -n1 | sed 's/^/FFmpeg: /' || true
say ""

SRC=(-f lavfi -i "testsrc2=size=1280x720:rate=30:duration=1")

say "── NVIDIA ─────────────────────────────────────────"
if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
  while IFS= read -r line; do dim "GPU: $line"; done < <(nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader 2>/dev/null)
  dim "Capabilities en el contenedor: ${NVIDIA_DRIVER_CAPABILITIES:-no definidas} (debe incluir 'video')"
  probe "h264_nvenc" "${SRC[@]}" -c:v h264_nvenc -preset p5 -tune hq -rc vbr -cq 23
  probe "hevc_nvenc" "${SRC[@]}" -c:v hevc_nvenc -preset p5 -tune hq -rc vbr -cq 23
  if "$FFMPEG" -hide_banner -encoders 2>/dev/null | grep -q av1_nvenc; then
    probe "av1_nvenc" "${SRC[@]}" -c:v av1_nvenc -preset p5 -tune hq -rc vbr -cq 23
  else
    dim "av1_nvenc no está compilado en este FFmpeg (normal en GPUs sin AV1)."
  fi
  # Decodificación por hardware
  tmp_sample="$(mktemp --suffix=.mp4)"
  if "$FFMPEG" -hide_banner -nostdin -loglevel error "${SRC[@]}" -c:v libx264 -pix_fmt yuv420p -y "$tmp_sample" 2>/dev/null; then
    probe "decode_hwaccel_cuda" -hwaccel cuda -hwaccel_output_format cuda -i "$tmp_sample"
    probe "decode_h264_cuvid" -c:v h264_cuvid -i "$tmp_sample"
  fi
  rm -f "$tmp_sample"
else
  dim "nvidia-smi no disponible dentro del contenedor."
  dim "Revisa --gpus, NVIDIA_DRIVER_CAPABILITIES=compute,video,utility y el toolkit del host."
fi
say ""

say "── Intel (QSV / VAAPI) ────────────────────────────"
found_intel=0
for node in /dev/dri/renderD*; do
  [ -e "$node" ] || continue
  found_intel=1
  drv="$(vainfo --display drm --device "$node" 2>/dev/null | grep -oiE 'Intel iHD driver|Intel i965 driver|Mesa Gallium' | head -1)"
  if [ -z "$drv" ]; then
    # El nodo puede ser la GPU NVIDIA (sin VAAPI) u otro device: no se prueba aquí.
    dim "$node — sin VAAPI Intel/Mesa; se omite (probablemente GPU NVIDIA)."
    continue
  fi
  dim "$node — $drv"
  # QSV (oneVPL: Gen 12+). En algunas combinaciones driver/kernel falla con
  # "Function not implemented"; VAAPI sobre el MISMO nodo es el respaldo válido.
  probe "h264_qsv@$node" -init_hw_device "qsv=hw:$node" -filter_hw_device hw \
        "${SRC[@]}" -vf "format=nv12,hwupload=extra_hw_frames=64" -c:v h264_qsv -preset medium -global_quality 23
  probe "hevc_qsv@$node" -init_hw_device "qsv=hw:$node" -filter_hw_device hw \
        "${SRC[@]}" -vf "format=nv12,hwupload=extra_hw_frames=64" -c:v hevc_qsv -preset medium -global_quality 23
  probe "h264_vaapi@$node" -vaapi_device "$node" \
        "${SRC[@]}" -vf "format=nv12,hwupload" -c:v h264_vaapi -global_quality 23
  probe "hevc_vaapi@$node" -vaapi_device "$node" \
        "${SRC[@]}" -vf "format=nv12,hwupload" -c:v hevc_vaapi -global_quality 23
done
if [ "$found_intel" = 0 ]; then
  dim "No hay /dev/dri/renderD*: revisa devices: /dev/dri y group_add RENDER_GID en compose."
fi
say ""

say "── CPU ────────────────────────────────────────────"
probe "libx264" "${SRC[@]}" -c:v libx264 -preset medium -crf 20
probe "libx265" "${SRC[@]}" -c:v libx265 -preset medium -crf 24
say ""

total=${#L_STATUS[@]}; good=0
for s in "${L_STATUS[@]}"; do [ "$s" = "ok" ] && good=$((good+1)); done
ELAPSED=$(( $(date +%s) - START_TS ))

if [ "$JSON" = 1 ]; then
  printf '{"summary":{"ok":%d,"total":%d,"elapsed_s":%d,"ffmpeg":"%s"}}\n' \
    "$good" "$total" "$ELAPSED" "$(json_escape "$FFMPEG")"
else
  printf 'Resultado: %d/%d encoders operativos (%ds).\n' "$good" "$total" "$ELAPSED"
  if [ "$good" -eq 0 ]; then
    printf '\033[31mNingún encoder funciona. Revisa host-check.sh antes de continuar.\033[0m\n'
  fi
fi