---
name: refine-admin
description: Cómo añadir recursos y páginas en el panel Refine v5 + shadcn de Video Studio (dataProvider REST, liveProvider WebSocket, tema oscuro). Úsala al crear listas, formularios o páginas del admin.
---

# Panel Refine

## Dónde está

- `apps/web/src/lib/dataProvider.ts` — REST contra Fastify.
- `apps/web/src/App.tsx` — `<Refine>` + QueryClient.
- `apps/web/src/pages/` — páginas a medida (dashboard hoy; editor, grabar y hardware después).
- `apps/web/src/components/ui/` — componentes shadcn (button, card, badge…).

## Contrato del dataProvider

```
GET    /api/<resource>?page=1&pageSize=20&sort=field&order=asc&<filtros>
GET    /api/<resource>/<id>
POST   /api/<resource>
PATCH  /api/<resource>/<id>
DELETE /api/<resource>/<id>
```

Las listas responden `{ data, total, page, pageSize }`. Refine usa TanStack Query v5 por debajo: **no añadas SWR, axios ni otra capa de fetching**.

## Añadir un recurso (receta)

1. Tabla + migración en `apps/server/drizzle/` y esquema Drizzle en `src/db/schema.ts`.
2. Rutas zod en `apps/server/src/routes/<recurso>.ts` (validar body y query).
3. Registrar el recurso en `apps/web/src/App.tsx` con `resources={[{ name: 'videos', list: '/videos' }]}`.
4. Página con `useTable`/`useList` de `@refinedev/core` y componentes de `components/ui`.
5. Añadir el recurso a esta skill y a `AGENTS.md` si cambia el flujo.

## shadcn

- El proyecto usa Tailwind 3 + CSS variables (tema oscuro por defecto en `src/index.css`).
- Para añadir componentes: `pnpm dlx shadcn@latest add <componente>` (requiere red, ejecución explícita).
- `components.json` ya apunta a `@/components` y `@/lib/utils`.
- No instales registros de terceros sin revisar el código que añaden.

## WebSocket

- `/ws` emite eventos `{ topic, type, payload, ts }`.
- El `liveProvider` (F2) se suscribe y refresca listas de `jobs` y `projects`.
- Para SSE de IA: `/api/events/sse`.

## Atajos y UX del editor (F2+)

`espacio` play/pausa · `J/K/L` transporte · `S` cortar · `Ctrl+Z` / `Ctrl+Shift+Z` deshacer/rehacer · `Ctrl+V` pegar imagen como overlay.

## Errores típicos

- Llamar a `fetch` dentro de componentes: usa hooks de Refine o `useQuery`.
- Devolver `{ data }` sin `total` en listas: la paginación de Refine se rompe.
- Romper el tema: usa variables CSS (`bg-card`, `text-muted-foreground`), no colores hex sueltos.