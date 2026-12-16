# syntax=docker/dockerfile:1.7
# ============================================================================
# Video Studio — imagen de la aplicación (Fastify + frontend + FFmpeg + Chrome)
# Base Ubuntu 24.04 (coincide con el host). Usuario no root (PUID/PGID).
#
# FFmpeg viene del propio Ubuntu 24.04: la build de Ubuntu incluye
# h264_nvenc/hevc_nvenc/av1_nvenc, * _qsv (oneVPL) y *_vaapi. Copiar binarios
# de otras distros rompe por versiones de libx264/libvpx/glibc.
# ============================================================================

ARG NODE_VERSION=22

# --- 1. Binario de Node (evita depender de repos apt externos) ---------------
FROM node:${NODE_VERSION}-bookworm-slim AS node-src

# --- 2. Dependencias y compilación ------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate
ENV CI=1
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/remotion/package.json packages/remotion/
RUN --mount=type=cache,target=/pnpm-store \
    pnpm config set store-dir /pnpm-store && pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @videostudio/shared build \
 && pnpm --filter @videostudio/remotion build \
 && pnpm --filter @videostudio/server build \
 && pnpm --filter @videostudio/web build

# Chrome Headless Shell que usa @remotion/renderer (se cachea en el proyecto
# más cercano a cwd: packages/remotion/node_modules/.remotion).
RUN pnpm --filter @videostudio/remotion exec remotion browser ensure

# Paquete autocontenido: dist + node_modules reales (pnpm usa symlinks, así que
# copiar apps/server/node_modules a mano dejaría enlaces roto).
RUN pnpm --filter @videostudio/server deploy --prod --legacy /out

# --- 3. Runtime de desarrollo (bind mount de /repo) --------------------------
FROM ubuntu:24.04 AS dev
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl tini tar gosu ffmpeg vainfo libvpl2 libmfx-gen1.2 \
      intel-media-va-driver-non-free intel-gpu-tools \
 && rm -rf /var/lib/apt/lists/*
# Node + npm + corepack (pnpm se activa con corepack)
COPY --from=node-src /usr/local/bin /usr/local/bin
COPY --from=node-src /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN corepack enable
WORKDIR /repo
COPY docker/dev-server.sh /usr/local/bin/dev-server.sh
RUN chmod +x /usr/local/bin/dev-server.sh
ENV NODE_ENV=development
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/usr/local/bin/dev-server.sh"]

# --- 4. Runtime de producción ------------------------------------------------
FROM ubuntu:24.04 AS runtime
ENV DEBIAN_FRONTEND=noninteractive
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    FFPROBE_PATH=/usr/bin/ffprobe \
    PLAYWRIGHT_BROWSERS_PATH=/opt/remotion/browsers

# Dependencias de sistema: FFmpeg (NVENC/QSV/VAAPI), Intel iHD/oneVPL,
# Chrome headless (Remotion) y utilidades de diagnóstico.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl tini tar ffmpeg vainfo libvpl2 libmfx-gen1.2 \
      intel-media-va-driver-non-free intel-gpu-tools \
      # --- Chrome headless (guía oficial de Remotion para Docker) ---
      libnss3 libnspr4 libdbus-1-3 libatk1.0-0t64 libatk-bridge2.0-0t64 \
      libcups2t64 libdrm2 libgbm1 libxkbcommon0 libxcomposite1 libxdamage1 \
      libxfixes3 libxrandr2 libxext6 libx11-6 libxcb1 libxshmfence1 \
      libpango-1.0-0 libcairo2 libasound2t64 libatspi2.0-0t64 \
      libxss1 libxtst6 libxi6 \
      fonts-liberation fonts-noto-color-emoji fonts-inter libvulkan1 \
 && rm -rf /var/lib/apt/lists/* \
 && ldconfig

# Node (copiado del stage oficial)
COPY --from=node-src /usr/local/bin/node /usr/local/bin/node

# Verificación de build: la build de FFmpeg DEBE traer los encoders que usa
# el planificador. Si Ubuntu cambia la compilación, el build falla aquí.
RUN set -eux; \
    ffmpeg -hide_banner -encoders 2>/dev/null > /tmp/encoders.txt; \
    for enc in h264_nvenc hevc_nvenc av1_nvenc h264_qsv hevc_qsv h264_vaapi; do \
      grep -q " ${enc} " /tmp/encoders.txt || { echo "Falta el encoder ${enc}"; exit 1; }; \
    done; \
    ffmpeg -hide_banner -version | head -n1

# Usuario no root con el UID/GID del host
ARG PUID=1000
ARG PGID=1000
# Ubuntu 24.04 ya trae el grupo/usuario 1000 (ubuntu): se reutiliza el UID/GID
# numérico si existe y solo se crea lo que falte.
RUN set -eux; \
    getent group "${PGID}" >/dev/null || groupadd -g "${PGID}" app; \
    getent passwd "${PUID}" >/dev/null || useradd -u "${PUID}" -g "${PGID}" -m -s /bin/bash app

WORKDIR /app
COPY --from=build /out ./
COPY --from=build /repo/apps/web/dist ./public
# Chrome Headless Shell de Remotion: el worker lo busca en /app/node_modules/.remotion
COPY --from=build /repo/packages/remotion/node_modules/.remotion ./node_modules/.remotion
RUN chmod -R a+rX /app/node_modules/.remotion
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY docker/healthcheck-app.sh /usr/local/bin/healthcheck-app.sh
COPY scripts/gpu-probe.sh /usr/local/bin/gpu-probe.sh
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/healthcheck-app.sh /usr/local/bin/gpu-probe.sh

USER ${PUID}:${PGID}
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=5 \
  CMD ["/usr/local/bin/healthcheck-app.sh"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/usr/local/bin/entrypoint.sh"]