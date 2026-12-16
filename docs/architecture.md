# Arquitectura

La fuente de verdad de las reglas es `AGENTS.md`. Este documento explica cómo encajan
las piezas y dónde mirar cuando algo falla.

## Vista general

```
┌──────────────────────────────┐        ┌────────────────────────────┐
│ app (Ubuntu 24.04)           │        │ whisper (CUDA + cuDNN)     │
│  Fastify 5  ·  /api /ws /sse │◀──────▶│  FastAPI + faster-whisper  │
│  SQLite (better-sqlite3)     │  HTTP  │  :8000 (solo red interna)  │
│  FFmpeg 6.1 (NVENC/QSV/VAAPI)│        └────────────────────────────┘
│  Remotion (Chrome headless)  │
└──────────────┬───────────────┘
               │ bind mount
        ${DATA_DIR} (~/VideoStudio)
```

- **app** sirve el frontend compilado y la API en `127.0.0.1:3000`.
- **whisper** no publica puertos: solo lo alcanza `app` por la red de Compose.
- **toolbox** (perfil `tools`) aporta Node + pnpm para instalar, testear y sincronizar
  agentes sin instalar nada en el host.
- **ollama** es opcional (perfil `ollama`) y nunca arranca por defecto.

## Flujo de una edición

1. Se sube el vídeo a `uploads/`; el original es **inmutable**.
2. Se generan proxies 720p y miniaturas en `proxies/` (F1).
3. El editor escribe **cortes** en `edl_cuts` (source time, con `enabled`).
4. `deriveTimeline()` calcula los segmentos conservados; no se persisten.
5. La transcripción (F3) aporta palabras con timestamps para editar por texto.
6. El render (F4) usa la misma EDL y la misma composición de Remotion que la preview.
7. Los exports van a `exports/`; nunca se sobrescribe un original.

## Base de datos

SQLite en `${DATA_DIR}/db/videostudio.db` con WAL. Las migraciones son SQL plano en
`apps/server/drizzle/*.sql` y se aplican en orden con el runner propio
(`apps/server/src/db/migrate.ts`), que registra cada una en `__migrations`.

El esquema completo (settings, hardware, videos, media, projects, EDL y versiones,
transcripción, jobs, presets, exports, markers, proveedores de IA) se implementa fase a
fase; F0 solo crea `settings` y `__migrations`.

## API y eventos

| Ruta | Uso |
|---|---|
| `GET /api/health` | contrato compartido con la UI; comprueba BD, FFmpeg, datos y whisper |
| `GET /api/events/sse` | streaming de IA (F6), con heartbeat cada 15 s |
| `WS /ws` | eventos `{ topic, type, payload, ts }` para jobs y proyectos |

El frontend usa Refine v5 con un `dataProvider` REST y TanStack Query v5. No hay axios,
SWR ni fetch suelto en componentes.

## Decisiones que afectan al diseño

- **Cortes de primera clase**: activar/desactivar es un `UPDATE` booleano; nunca se
  reescriben segmentos.
- **Todo en source time**: el tiempo de salida se calcula y se usa solo para pintar.
- **Jobs en SQLite**: progreso real con `-progress pipe:1`; pausa/cancelación por grupo
  de procesos y estado `interrupted` al reiniciar.
- **Carriles**: NVENC 2 · QSV 1 · VAAPI 1 · CPU 1. Los exports finales prefieren NVENC.
- **IA local primero**: proveedores OpenAI-compatible, claves cifradas y aprobación
  humana obligatoria para aplicar sugerencias.

## Dónde está cada cosa

| Necesitas… | Mira en… |
|---|---|
| reglas y comandos | `AGENTS.md` |
| EDL y timeline | `packages/shared/src/edl/timeline.ts` |
| API y eventos | `apps/server/src/app.ts`, `routes/`, `ws/` |
| panel | `apps/web/src/pages/`, `components/ui/` |
| composición 9:16 | `packages/remotion/src/` |
| worker de transcripción | `services/whisper/` |
| Docker y GPU | `docker/`, `compose.yaml`, `scripts/gpu-probe.sh` |
| agentes y skills | `.agents/`, `scripts/agents-sync.ts`, `docs/agents.md` |