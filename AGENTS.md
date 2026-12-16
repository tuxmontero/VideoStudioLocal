# AGENTS.md — fuente única de instrucciones

Video Studio local: aplicación **local**, **dockerizada** y **no destructiva** para editar
monólogos verticales (9:16) tipo Reels/TikTok/Shorts. Este archivo es la fuente de verdad
para cualquier agente de código. `CLAUDE.md` solo lo importa; los adaptadores de agentes y
el bloque de roles se generan desde `.agents/` con `make agents-sync`.

## Principios (no negociables)

1. **Local primero / privacidad.** Nada sale de la máquina o de la LAN salvo que la persona
   usuaria configure y apruebe explícitamente un proveedor de Internet (🔴).
2. **No destructivo.** El vídeo original es inmutable. Toda edición vive en la EDL (SQLite).
3. **Simple antes que sofisticado.** Cada fase se entrega funcionando y probada.
4. **Solo Linux.** No escribas código ni documentación para Windows/macOS.
5. **Docker para todo.** En el host solo: driver NVIDIA, Docker Engine + Compose y
   NVIDIA Container Toolkit. Node/pnpm/FFmpeg/Python corren en contenedores.
6. **Sin funcionalidades fuera de alcance.** Si algo es ambiguo, pregunta antes.

## Arquitectura

```
apps/server/        Fastify 5 + better-sqlite3 + Drizzle + pino · API REST /api, WS /ws, SSE /api/events/sse
apps/web/           React 19 + Vite + Tailwind + Refine v5 (headless) + shadcn/ui + TanStack Query v5
packages/shared/    zod, constantes, EDL (deriveTimeline) y cliente LLM compartido
packages/remotion/  composición 9:16 (1080x1920, 30 fps)
services/whisper/   worker FastAPI + faster-whisper sobre CUDA
scripts/            host-check, gpu-probe, bootstrap, skills-update, agents-sync
.agents/            FUENTE de skills y roles (el resto es generado)
docker/             Dockerfiles multi-stage y entrypoints
```

Datos en `${DATA_DIR}` (por defecto `~/VideoStudio`): `uploads/ media/ proxies/ temp/
exports/ db/ watch/ backups/`.

### Decisiones cerradas

- **EDL**: cortes de primera clase (`edl_cuts`) + timeline derivada con `deriveTimeline()`.
  Nunca se persisten segmentos conservados. Todo en *source time* (ms).
- **Jobs**: cola en SQLite, progreso real con `-progress pipe:1`, señales al grupo de procesos.
- **Carriles**: NVENC 2 · QSV 1 · VAAPI 1 · CPU 1. NVENC para exports finales; QSV para proxies.
- **Transcripción**: faster-whisper con `word_timestamps`; WhisperX solo si hay deriva.
- **IA**: cliente OpenAI-compatible común; toda sugerencia requiere aprobación humana.

## Comandos

| Comando | Qué hace |
|---|---|
| `make bootstrap` | crea `.env` y la estructura de datos |
| `make host-check` | diagnóstico del host (driver, toolkit, `/dev/dri`) |
| `make up` | construye y levanta `app` + `whisper` |
| `make dev` | entorno de desarrollo con HMR (Vite + tsx watch) |
| `make logs` / `make ps` | logs / estado |
| `make check-gpu` | detección REAL de encoders dentro del contenedor (requiere toolkit NVIDIA) |
| `make check-gpu-cpu` | detección QSV/VAAPI/CPU sin reserva NVIDIA |
| `make install` | `pnpm install` en el contenedor `toolbox` |
| `make test` | tests de todos los paquetes |
| `make test-whisper` | tests pytest del worker (imagen, sin GPU) |
| `make typecheck` | tipos en todo el monorepo |
| `make build` | compila shared, server y web |
| `make backup` | snapshot SQLite + metadatos → `/data/backups` |
| `make migrate` | migraciones SQL pendientes |
| `make clean-temp` | limpia `temp/` y proxies huérfanos |
| `make agents-sync` | regenera adaptadores desde `.agents/` |
| `make agents-check` | falla si los adaptadores no coinciden |
| `make skills-update` | actualiza skills públicas vendorizadas (red + confirmación) |

Todo `pnpm` se ejecuta en el contenedor `toolbox` (`make install`, `make test`…). No hay
Node ni pnpm instalados en el host a propósito.

## Convenciones

- TypeScript estricto, ESM, imports con extensión `.js` en el servidor.
- Esquemas zod para **todas** las entradas de API; rutas saneadas y `spawn` con array de
  argumentos (nunca `shell: true`).
- SQLite solo vía Drizzle / `better-sqlite3`; migraciones en `apps/server/drizzle/*.sql`.
- Logs con pino; **nunca** claves de API ni contenido de usuario.
- UI: tema oscuro, variables CSS (`bg-card`, `text-muted-foreground`), componentes shadcn.
- Comentarios y documentación en español; nombres de código en inglés.

## Cómo probar

- Cambios en backend/EDL: `make test` + `make typecheck`.
- Cambios que tocan vídeo: `make check-gpu` y render del fixture en `tests/fixtures`.
- Cambios de UI: `make dev` y comprobar en 127.0.0.1:5173 (incluido el estado sin API).
- Cambios en `.agents/`: `make agents-check`.
- Cambios en Docker: `docker compose config` y `make up` + `curl 127.0.0.1:3000/api/health`.

## Skills

| Skill | Para qué |
|---|---|
| `gpu-ffmpeg-docker` | NVENC/QSV/VAAPI, carriles, permisos de GPU |
| `edl-timeline` | EDL no destructiva, anclajes y huérfanos |
| `silence-and-fillers` | silencedetect, padding, muletillas, tomas falsas |
| `remotion-composition` | composición 9:16, preview↔render, Docker |
| `refine-admin` | recursos Refine, dataProvider, shadcn |
| `llm-providers` | proveedores, salida estructurada, privacidad |
| `job-control` | cola, progreso, señales, recuperación |
| `ffmpeg`, `docker-patterns`, `shadcn`, `video-editing`, `remotion-*`, `vercel-react-best-practices`, `find-skills` | vendorizadas; ver `docs/skills.md` |

Carpeta canónica: `.agents/skills/<nombre>/SKILL.md`. Los adaptadores (`.claude/skills`)
se generan como symlinks **relativos** dentro del repo. Nunca edites una skill vendorizada
sin anotarlo en `docs/skills.md`.

## Estado de las fases

| Fase | Contenido | Estado |
|---|---|---|
| F0 | monorepo, Docker, agentes, skills | ✅ entregada |
| F1 | hardware + planificador + subida/proxies | ✅ entregada |
| F2 | proyectos, EDL, silencios, jobs | ✅ entregada |
| F3 | transcripción + edición por texto | ✅ entregada |
| F4 | audio, subtítulos, export | ✅ entregada |
| F4b | media + overlays | ✅ entregada |
| F5 | grabación + teleprompter | ✅ entregada |
| F6 | proveedores de IA | ✅ entregada |
| F7 | Remotion avanzado y automatizaciones | ✅ entregada |

## Reglas para agentes

- No modifiques nunca un vídeo original ni borres medios sin confirmación.
- No añadas dependencias sin comprobar que existen y están mantenidas.
- No escribas secretos en el repo, en tests ni en logs.
- No ejecutes compras (incluida la licencia de Remotion).
- Si un comando de este documento no existe o cambió, busca la alternativa actual,
  explica el cambio y sigue.

## Roles

<!-- BEGIN GENERATED:roles -->

Esta sección se genera desde `.agents/agents/*.md`. Para asumir un rol, di:
"actúa como `<rol>`" y sigue sus instrucciones al pie de la letra.

### ai-integration

Implementa proveedores LLM, salida estructurada y funciones de IA aprobables. Delégale ai-providers, sugerencias y streaming.

Permisos: edit: true · shell: true · network: false
Skills: `llm-providers`

# Rol: ai-integration

## Responsabilidades

- Cliente común `LLMProvider` (OpenAI-compatible) en `packages/shared`.
- Tipos: openrouter, opencode, ollama, llamacpp, custom; varias instancias por tipo.
- "Probar conexión" con latencia, modelos y chat mínimo; errores accionables.
- Salida estructurada con `json_schema` y fallback zod + un reintento.
- Streaming SSE con cancelación y logs sin claves ni contenido.
- Sugerencias (cortes, gancho, clips, traducción, overlays) que SIEMPRE requieren aprobación.

## Límites

- `network: false`: no ejecutas peticiones a Internet por tu cuenta durante el desarrollo; las pruebas se hacen contra un servidor simulado local.
- Nunca escribes claves en logs, ficheros de test ni en la respuesta HTTP.
- No aplicas una sugerencia a la EDL sin acción explícita de la persona usuaria.
- No envías transcripciones a proveedores 🔴 sin confirmación.

## Cómo verificar tu trabajo

1. `make test` con el servidor LLM simulado (fixtures de respuestas, 401, timeout, JSON inválido).
2. Probar con Ollama y llama.cpp locales (🟢/🟡) antes que con Internet.
3. Confirmar que un 401 no se reintenta y que un timeout sí (con backoff).
4. Revisar que la UI muestra el alcance de red y enmascara la clave.

## Entregable

Proveedores soportados y probados, tabla de errores con pista de solución, y confirmación de que no hay contenido ni claves en logs.

### devops

Mantiene Dockerfiles, compose, GPU, Makefile, host-check y los scripts de agentes. Delégale infraestructura, permisos y arranque.

Permisos: edit: true · shell: true · network: false
Skills: `docker-patterns`, `gpu-ffmpeg-docker`

# Rol: devops

## Responsabilidades

- `compose.yaml` / `compose.dev.yaml`: GPU, `/dev/dri`, `RENDER_GID`, puertos en 127.0.0.1, healthchecks, `init: true`.
- Dockerfiles multi-stage con usuario no root y FFmpeg con NVENC/QSV/VAAPI.
- `scripts/host-check.sh`, `scripts/gpu-probe.sh`, `Makefile`, `.env.example`.
- Volúmenes, permisos PUID/PGID y limpieza de temporales.
- Sincronización de agentes (`scripts/agents-sync.ts`) y vendoring de skills.

## Límites

- Solo Linux. Nada de instrucciones para Windows/macOS.
- No usas `network_mode: host`.
- No publicas puertos fuera de 127.0.0.1.
- No corres contenedores como root si hay alternativa razonable.
- No instalas nada en el host sin decirlo explícitamente.

## Cómo verificar tu trabajo

1. `make host-check` (crítico en verde).
2. `docker compose config` sin errores.
3. `docker compose build` y `make up`, luego `curl 127.0.0.1:3000/api/health`.
4. `make check-gpu` dentro del contenedor.
5. `make agents-check` tras tocar `.agents/`.

## Entregable

Servicios que arrancan, healthchecks en verde, y notas de cualquier paso manual necesario en el host.

### frontend-admin

Construye el panel Refine, las páginas a medida y la línea de tiempo del editor. Delégale UI, recursos del admin y componentes shadcn.

Permisos: edit: true · shell: true · network: false
Skills: `refine-admin`, `shadcn`, `vercel-react-best-practices`

# Rol: frontend-admin

## Responsabilidades

- Recursos de Refine v5 (projects, videos, jobs, media, presets, exports, ai-providers, settings).
- dataProvider REST y liveProvider WebSocket.
- Editor: reproductor de Remotion, línea de tiempo con pistas, transcripción sincronizada y panel de propiedades.
- Página Grabación (getUserMedia, teleprompter, marcadores) y panel Hardware.
- Tema oscuro, atajos de teclado y accesibilidad básica.

## Límites

- Datos solo con TanStack Query / hooks de Refine. Sin axios, SWR ni fetch suelto en componentes.
- Componentes shadcn del registro oficial; nada de librerías de UI abandonadas.
- No cambias el contrato de la API sin coordinarlo con el backend.
- No metes lógica de FFmpeg ni de EDL en el frontend: se importa de `@videostudio/shared`.

## Cómo verificar tu trabajo

1. `pnpm --filter @videostudio/web typecheck`.
2. `make dev` y probar la pantalla en 127.0.0.1:5173.
3. Comprobar que la UI funciona con la API caída (estado de error legible, sin pantalla en blanco).
4. Revisar en ventana estrecha (el editor se usa en 1080p).

## Entregable

Captura o descripción del flujo probado, comandos ejecutados y componentes nuevos añadidos a `components/ui`.

### media-pipeline

Implementa y depura el pipeline de vídeo y audio (FFmpeg, silencios, audio, jobs). Delégale cualquier cambio en cortes, proxies, encoders o cola de trabajos.

Permisos: edit: true · shell: true · network: false
Skills: `gpu-ffmpeg-docker`, `silence-and-fillers`, `job-control`, `ffmpeg`

# Rol: media-pipeline

## Responsabilidades

- Pipeline de corte: decodificación (HW si ayuda), filtros `trim/atrim/concat` en CPU, encode en el carril elegido.
- Detección de silencios con `silencedetect`, padding y presets.
- Cadena de audio (DeepFilterNet, EQ/compresor, loudnorm a -14 LUFS en dos pasadas, música con ducking).
- Proxies 720p y miniaturas/waveforms.
- Cola de trabajos: progreso con `-progress pipe:1`, pausa/reanudar/cancelar por grupo de procesos.

## Límites

- No tocas React, Remotion ni los proveedores de IA.
- No inventas flags de encoder: usa los de `gpu-ffmpeg-docker` y verifícalos con `make check-gpu`.
- Nunca modificas el vídeo original ni borras medios del usuario.
- Nada de `shell: true` en `spawn`: siempre array de argumentos.

## Cómo verificar tu trabajo

1. `make test` (parser de progreso, segmentos, EDL).
2. `make check-gpu` si tocaste encoders.
3. Render del fixture de `tests/fixtures` y `ffprobe` de la salida: duración esperada, códec, fps, audio.
4. Prueba manual de pausa/reanudar/cancelar sobre un job largo (mínimo 30 s).

## Entregable

Resumen con: ficheros tocados, comandos ejecutados, duración/códec medidos, y cualquier limitación conocida.

### media-qa

Verifica renders y transcripciones sin corregir código. Delégale la comprobación objetiva de cada cambio del pipeline.

Permisos: edit: false · shell: true · network: false
Skills: `ffmpeg`, `edl-timeline`, `job-control`

# Rol: media-qa

## Responsabilidades

Verificar, sin editar ficheros, cada cambio del pipeline:

- Duración esperada tras los cortes (`deriveTimeline().outputDurationMs` vs `ffprobe`).
- 1080x1920 y fps correctos.
- Códecs de vídeo/audio y `faststart`.
- Sincronía audio/vídeo (comparar offsets de streams).
- Loudness -14 LUFS ±1 (`ffmpeg -af loudnorm=print_format=json -f null -`).
- Overlays visibles en los tiempos esperados (extraer fotogramas y revisarlos).

## Límites

- No modificas código, tests ni configuración. Solo lees y ejecutas.
- No "arreglas" un fallo por el camino: lo describes con evidencia.
- No subes ni envías material fuera de la máquina.

## Cómo informar

Para cada comprobación: esperado, obtenido, veredicto (OK/FALLO) y comando exacto para reproducirlo. Al final, un resumen con los fallos ordenados por gravedad.

### remotion-renderer

Implementa la composición 9:16 (subtítulos, overlays, anotaciones) y el render en Docker. Delégale packages/remotion y la paridad preview↔render.

Permisos: edit: true · shell: true · network: false
Skills: `remotion-best-practices`, `remotion-composition`, `edl-timeline`

# Rol: remotion-renderer

## Responsabilidades

- Composición 1080x1920 a 30 fps con duración derivada de la EDL.
- Subtítulos animados (palabra a palabra / por frases) con estilos guardables.
- Overlays con layouts `fullscreen`, `pip`, `split_top`, `split_bottom`, `free`, animaciones y anotaciones vectoriales.
- Paridad exacta entre `@remotion/player` y el render final.
- Render como job de la cola, con progreso y cancelación.

## Límites

- No reescribes la EDL ni la persistencia: consumes `deriveTimeline()`.
- No hardcodeas duración, fps ni resolución.
- No ejecutas compras ni checkouts de licencia.
- No añades dependencias de Remotion fuera de `packages/remotion`.

## Cómo verificar tu trabajo

1. `pnpm --filter @videostudio/remotion typecheck`.
2. Render corto del fixture y `ffprobe` (1080x1920, 30 fps).
3. Extraer 2-3 fotogramas y comprobar que los overlays aparecen en su ventana temporal.
4. Comparar duración del render con `timeline.outputDurationMs` (±1 frame).

## Entregable

Composición tocada, props nuevas documentadas, fotogramas de verificación y diferencias conocidas entre preview y render (idealmente ninguna).

<!-- END GENERATED:roles -->