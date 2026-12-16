# Agentes y adaptadores

## Fuente de verdad

- Instrucciones: `AGENTS.md` (y `CLAUDE.md`, que solo lo importa).
- Skills: `.agents/skills/<id>/SKILL.md`.
- Roles: `.agents/agents/<rol>.md` con frontmatter neutral
  (`name`, `description`, `skills`, `permissions`, `model`).

`make agents-sync` genera los adaptadores y `make agents-check` falla si hay deriva.

## Documentación consultada

| Agente | Enlace | Fecha | Qué se tomó |
|---|---|---|---|
| OpenCode V2 (agentes) | <https://opencode.ai/docs/agents/> | 2026-12-16 | `.opencode/agents/<name>.md`, `description`, `mode: subagent`, `permissions: [{action, resource, effect}]`, `model` |
| OpenCode V2 (skills) | <https://opencode.ai/docs/skills/> | 2026-12-16 | `.opencode/skills/<id>/SKILL.md`; `.agents/skills` es fuente de compatibilidad nativa → no se duplica |
| OpenCode V2 (permisos) | <https://opencode.ai/docs/permissions/> | 2026-12-16 | acciones `read`, `grep`, `glob`, `edit`, `shell`, `webfetch`, `websearch` |
| Claude Code (subagentes) | <https://docs.claude.com/en/docs/claude-code/sub-agents> | 2026-12-16 | `.claude/agents/<name>.md`, `name`, `description`, `tools`, `model` |
| Agent Skills (formato) | <https://agents.md/> | 2026-12-16 | bloque de roles para agentes sin subagentes nativos |

## Adaptadores implementados

| Adaptador | Salida | Notas |
|---|---|---|
| `claude` | `.claude/agents/*.md` + `.claude/skills/*` | skills como symlinks **relativos** (`../../.agents/skills/<id>`) |
| `opencode` | `.opencode/agents/*.md` | skills leídas de `.agents/skills` por descubrimiento nativo |
| `generic` | bloque entre marcadores en `AGENTS.md` | para Codex, Cursor, Gemini CLI: "actúa como `<rol>`" |

Cada fichero generado lleva la cabecera:

```
GENERADO — no editar, modificar .agents/… y ejecutar: make agents-sync
```

## Mapeo de permisos

| Neutral | Claude Code | OpenCode V2 |
|---|---|---|
| `edit: true` | `Edit`, `Write` | `edit * allow` |
| `edit: false` | sin `Edit`/`Write` | `edit * deny` |
| `shell: true` | `Bash` | `shell * allow` |
| `shell: false` | sin `Bash` | `shell * deny` |
| `network: true` | `WebFetch`, `WebSearch` | `webfetch`/`websearch allow` |
| `network: false` | sin esas herramientas | `webfetch`/`websearch deny` |

`model: inherit` no se escribe en ningún adaptador (se hereda el de la sesión).

## Añadir un adaptador

1. Consulta la documentación **actual** del agente y añade la fila a la tabla de arriba.
2. Crea `scripts/agents-sync/adapters/<agente>.ts` implementando `Adapter`.
3. Regístralo en `ADAPTERS` de `scripts/agents-sync.ts`.
4. `make agents-sync && make agents-check`.

## Roles

- `media-pipeline` — FFmpeg, silencios, audio, jobs.
- `frontend-admin` — React, Refine, shadcn, editor.
- `remotion-renderer` — composición, subtítulos, overlays.
- `ai-integration` — proveedores LLM y sugerencias.
- `devops` — Docker, GPU, Makefile, host-check.
- `media-qa` — verificación sin edición (solo lectura y ejecución).