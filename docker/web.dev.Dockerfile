# syntax=docker/dockerfile:1.7
# Dev server de Vite con HMR. El código llega por bind mount.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && corepack enable && corepack prepare pnpm@10.18.0 --activate
WORKDIR /repo
EXPOSE 5173
CMD ["sh", "-lc", "pnpm install --prefer-offline && pnpm --filter @videostudio/web dev --host 0.0.0.0 --port 5173"]