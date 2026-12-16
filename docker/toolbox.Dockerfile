# syntax=docker/dockerfile:1.7
# Node 22 + pnpm para instalar, testear y sincronizar agentes sin tocar el host.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && corepack enable && corepack prepare pnpm@10.18.0 --activate
WORKDIR /workspace
CMD ["pnpm", "--version"]