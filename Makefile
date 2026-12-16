# ============================================================================
# Video Studio local — atajos. Todo corre en contenedores salvo host-check.
# ============================================================================
SHELL := /bin/bash
COMPOSE := docker compose
DEV_COMPOSE := docker compose -f compose.yaml -f compose.dev.yaml
TOOLBOX := $(COMPOSE) --profile tools run --rm toolbox

.DEFAULT_GOAL := help

.PHONY: help bootstrap host-check up dev down logs ps install test typecheck build \
        check-gpu check-gpu-cpu backup agents-sync agents-check skills-update toolbox-shell \
        shell db-shell clean clean-temp migrate test-whisper

help: ## Muestra esta ayuda
	@grep -hE '^[a-zA-Z_.-]+:.*?## ' $(MAKEFILE_LIST) \
		| sort \
		| awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

bootstrap: ## Crea .env y la estructura de datos en el host
	@./scripts/bootstrap.sh

host-check: ## Diagnóstico del host (GPU, Docker, toolkit, /dev/dri)
	@./scripts/host-check.sh

up: bootstrap ## Construye y levanta app + whisper
	$(COMPOSE) up -d --build
	@set -a; . ./.env 2>/dev/null; set +a; \
	echo ""; \
	echo "  Web:  http://localhost:$${APP_PORT:-3000}"; \
	echo "  Logs: make logs"

dev: bootstrap ## Entorno de desarrollo con HMR (Vite + tsx watch)
	$(DEV_COMPOSE) up --build

down: ## Para y elimina los contenedores del proyecto
	-$(DEV_COMPOSE) down --remove-orphans
	-$(COMPOSE) --profile tools --profile ollama down --remove-orphans

logs: ## Sigue los logs de app y whisper
	$(COMPOSE) logs -f --tail=200 app whisper

ps: ## Estado de los contenedores
	$(COMPOSE) ps

install: ## Instala dependencias (pnpm, dentro del contenedor toolbox)
	$(COMPOSE) --profile tools build toolbox
	$(TOOLBOX) "pnpm install"

test: ## Ejecuta los tests (compila shared primero)
	$(TOOLBOX) "pnpm test"

test-whisper: ## Tests del worker de transcripción (pytest, sin GPU)
	docker build -f services/whisper/Dockerfile --target test -t videostudio/whisper:test .
	docker run --rm videostudio/whisper:test

typecheck: ## Comprueba tipos (compila shared primero)
	$(TOOLBOX) "pnpm typecheck"

build: ## Compila shared, server y web
	$(TOOLBOX) "pnpm build"

check-gpu: ## Detección REAL de encoders DENTRO del contenedor app (requiere toolkit NVIDIA)
	$(COMPOSE) run --rm --no-deps --entrypoint /usr/local/bin/gpu-probe.sh app

check-gpu-cpu: ## Igual que check-gpu pero sin reserva NVIDIA (solo QSV/VAAPI/CPU)
	@docker image inspect videostudio/app:dev >/dev/null 2>&1 || { \
		echo "Construye la imagen primero: make up (o docker compose build app)"; exit 1; }
	docker run --rm --device /dev/dri --group-add $${RENDER_GID:-992} \
		--entrypoint /usr/local/bin/gpu-probe.sh videostudio/app:dev

backup: ## Copia consistente de la base de datos + metadatos de proyectos
	$(COMPOSE) exec -T app node dist/cli/backup.js

agents-sync: ## Regenera los adaptadores de agentes desde .agents/
	$(TOOLBOX) "node --experimental-strip-types scripts/agents-sync.ts"

agents-check: ## Falla si los adaptadores generados no coinciden con .agents/
	$(TOOLBOX) "node --experimental-strip-types scripts/agents-sync.ts --check"

skills-update: ## Actualiza las skills públicas vendorizadas (requiere red y confirmación)
	@./scripts/skills-update.sh

toolbox-shell: ## Shell interactiva con Node/pnpm sobre el repo
	$(COMPOSE) --profile tools run --rm --entrypoint /bin/bash toolbox

shell: ## Shell dentro del contenedor app
	$(COMPOSE) exec app /bin/bash

db-shell: ## Abre sqlite3 sobre la base de datos (solo lectura manual)
	$(COMPOSE) exec app node dist/cli/db-shell.js

migrate: ## Aplica migraciones pendientes
	$(COMPOSE) exec app node dist/cli/migrate.js

clean-temp: ## Vacía temp/ y proxies huérfanos
	$(COMPOSE) exec app node dist/cli/clean.js

clean: ## Elimina contenedores, imágenes locales del proyecto y volúmenes de modelos
	-$(DEV_COMPOSE) down --remove-orphans
	-$(COMPOSE) --profile tools --profile ollama down --remove-orphans
	-docker image rm videostudio/app:dev videostudio/whisper:dev videostudio/toolbox:dev videostudio/web-dev:dev 2>/dev/null
	@echo "Los datos en \$$DATA_DIR NO se han tocado."