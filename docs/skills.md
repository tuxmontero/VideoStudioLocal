# Skills

Dos tipos de skills conviven en `.agents/skills/` (fuente canónica, formato Agent Skills):

1. **Propias del proyecto** (mantenidas aquí).
2. **Públicas vendorizadas** (copiadas al repo, revisadas y registradas en `skills-lock.json`).

## Propias

| Skill | Contenido |
|---|---|
| `gpu-ffmpeg-docker` | detección NVENC/QSV/VAAPI, capability `video`, `/dev/dri` + `RENDER_GID`, carriles y calidad |
| `edl-timeline` | cortes como fuente de verdad, timeline derivada, anclajes y overlays huérfanos |
| `silence-and-fillers` | `silencedetect`, padding, presets, muletillas en español, tomas falsas |
| `remotion-composition` | composición 1080x1920, paridad preview↔render, render en Docker, fallback FFmpeg |
| `refine-admin` | recursos Refine, dataProvider REST, shadcn, atajos del editor |
| `llm-providers` | interfaz `LLMProvider`, tipos, salida estructurada, privacidad y claves |
| `job-control` | cola, progreso `-progress pipe:1`, señales por grupo, recuperación tras reinicio |

## Públicas vendorizadas

Instaladas con `npx skills add … -p -y --copy` (modo copia, sin symlinks hacia fuera) y
revisadas antes de commitear. Commit exacto en `skills-lock.json`.

| Skill | Origen | Commit | Qué ejecuta | Red |
|---|---|---|---|---|
| `ffmpeg` | digitalsamba/agent-video-toolkit | `af0405f9` | comandos `ffmpeg` de ejemplo | no |
| `video-editing` | affaan-m/ECC | `bf100d56` | guía de flujo; menciona ElevenLabs/fal.ai | sí, si se usan esos servicios (desactivado por defecto) |
| `docker-patterns` | affaan-m/ECC | `bf100d56` | guía Docker/Compose | no |
| `shadcn` | shadcn-ui/ui | `e6e247e8` | `npx shadcn@latest …` bajo demanda | sí (CLI de shadcn) |
| `vercel-react-best-practices` | vercel-labs/agent-skills | `18e8440f` | guía React/Next | no |
| `find-skills` | vercel-labs/skills | `aa68c188` | `npx skills find/add` si se invoca | sí |
| `remotion-best-practices` | remotion-dev/skills | `5aa7ec5d` | router + referencias | no |
| `remotion-captions` | remotion-dev/skills | `5aa7ec5d` | guía de subtítulos | no |
| `remotion-create` | remotion-dev/skills | `5aa7ec5d` | scaffolding de vídeo | sí (`npx remotion`) si se usa |
| `remotion-docs` | remotion-dev/skills | `5aa7ec5d` | consulta docs de Remotion | sí |
| `remotion-elements` | remotion-dev/skills | `5aa7ec5d` | `npx remotion elements` | sí |
| `remotion-interactivity` | remotion-dev/skills | `5aa7ec5d` | guía de markup | no |
| `remotion-license` | remotion-dev/skills | `5aa7ec5d` | información de licencia | sí (enlaces) |
| `remotion-maps` | remotion-dev/skills | `5aa7ec5d` | mapas (no usado en este proyecto) | sí (tiles) |
| `remotion-markup` | remotion-dev/skills | `5aa7ec5d` | guía de markup | no |
| `remotion-multimedia` | remotion-dev/skills | `5aa7ec5d` | vídeo/audio/imágenes | no |
| `remotion-render` | remotion-dev/skills | `5aa7ec5d` | render y flags | no |
| `remotion-saas` | remotion-dev/skills | `5aa7ec5d` | multi-tenant (no usado) | no |
| `remotion-studio` | remotion-dev/skills | `5aa7ec5d` | Remotion Studio | no |
| `remotion-upgrade` | remotion-dev/skills | `5aa7ec5d` | migraciones de versión | no |

### Desviaciones respecto al documento original

- `shadcn/ui` redirige a `shadcn-ui/ui`; se instaló la skill `shadcn` (la otra,
  `migrate-radix-to-base`, no aplica).
- `digitalsamba/claude-code-video-toolkit` se movió a `digitalsamba/agent-video-toolkit`.
- `affaan-m/everything-claude-code` se movió a `affaan-m/ECC`.
- `kajisho5/ffmpeg-skill` (opcional) no se instaló: `ffmpeg` de digitalsamba ya cubre el
  caso y reduce la superficie de revisión.

### Revisión de seguridad aplicada

- Búsqueda de patrones peligrosos (`curl|sh`, `wget|sh`, `sudo`, `brew`, `rm -rf /`,
  evaluación dinámica): **0 coincidencias**.
- No hay scripts ejecutables en las skills instaladas (solo documentación y snippets).
- `shadcn/SKILL.md` inyectaba contexto ejecutando ``!`npx shadcn@latest info --json` `` al
  cargarse: **neutralizado** (ahora pide ejecutarlo manualmente).
- `remotion-license/SKILL.md` permitía iniciar compras/checkout: **bloqueado** con una nota
  explícita (este repo no compra licencias).
- `video-editing` menciona ElevenLabs/fal.ai: se marcó como desactivado por defecto
  (local-first; requiere autorización explícita).

## Actualizar

```bash
make skills-update     # pide confirmación, descarga y muestra el diff
make agents-sync       # propaga las skills a .claude/skills
git diff .agents skills-lock.json   # revisar SIEMPRE antes de commitear
```

Un clon nuevo funciona sin red: el contenido está vendorizado y `skills-lock.json`
registra origen y commit. Para restaurar exactamente lo fijado:

```bash
npx skills install --frozen-lockfile
```