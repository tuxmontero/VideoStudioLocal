# Plan F3 — transcripción y edición por texto

> Documento de trabajo. Se actualiza al cerrar la fase y se resume en `docs/architecture.md`.
> **Estado: implementado y verificado** (ver «Resultado» al final). Sirve de registro de
> las decisiones tomadas.

## Alcance

1. **Transcribir** el audio del original con faster-whisper y `word_timestamps`, en el
   worker de `services/whisper`, como trabajo de la cola común.
2. **Guardar** una transcripción por vídeo con palabras en source time (ms), probabilidad
   y marca de muletilla.
3. **Editar por texto**: seleccionar palabras en el editor y convertirlas en un corte
   (`reason: 'text_selection'`), o quitar de golpe las muletillas detectadas.
4. **Ver el texto sincronizado** con la reproducción del proxy y buscar dentro de él.

Fuera de F3: subtítulos y estilos (F4), traducción y sugerencias con IA (F6), corrección
ortográfica automática y hablantes múltiples (no están en el roadmap).

## Decisiones que conviene discutir antes de escribir código

1. **Una transcripción por vídeo, reemplazable.** `transcripts.video_id` es `UNIQUE`;
   volver a transcribir borra palabras y las reinserta en una transacción. Re-transcribir
   **no toca los cortes**: referencian tiempo, no palabras.
2. **El worker decodifica el vídeo directamente** (faster-whisper usa PyAV). El servidor le
   manda la ruta relativa del original, ya validada, y el worker la resuelve dentro de su
   `/data` de solo lectura. No hay WAV intermedio, ni subida de audio, ni copia temporal.
3. **Protocolo NDJSON en streaming**, no un job asíncrono en el worker: `POST
   /v1/transcribe` devuelve un flujo con líneas `{"type":"progress"}` y una última
   `{"type":"result"}`. El servidor actualiza el job con cada evento. Cancelar = cortar la
   petición; el worker deja de iterar segmentos. No hay estado que sobreviva a un reinicio.
4. **La transcripción no se pausa.** Un job HTTP no se puede congelar como FFmpeg:
   `pause` devolverá `409` con un mensaje claro y la UI ofrecerá cancelar. Los handlers
   declaran si son pausables (`pausable: boolean`, por defecto `true`).
5. **Las muletillas se marcan al guardar**, con la lista de `silence-and-fillers`
   normalizada (sin acentos ni puntuación). Es determinista y testeable; en F6 se podrá
   sustituir por una lista configurable.
6. **Un solo trabajo de transcripción a la vez** contra el worker (una GPU de 4 GB). El
   planificador deja el segundo en `queued` en vez de competir por VRAM.

## Esquema de base de datos (migración `0003_transcripts.sql`)

```sql
CREATE TABLE transcripts (
  id          TEXT PRIMARY KEY,
  video_id    TEXT NOT NULL UNIQUE REFERENCES videos(id) ON DELETE CASCADE,
  language    TEXT NOT NULL,          -- 'es' o el detectado
  model       TEXT NOT NULL,          -- small, medium…
  duration_ms INTEGER NOT NULL,       -- duración del audio analizado
  word_count  INTEGER NOT NULL,
  text        TEXT NOT NULL,          -- palabras unidas, para buscar y copiar
  created_at  INTEGER NOT NULL
);

-- Una fila por palabra. `idx` es global y estable: la UI selecciona por índice.
CREATE TABLE transcript_words (
  transcript_id TEXT NOT NULL REFERENCES transcripts(id) ON DELETE CASCADE,
  idx           INTEGER NOT NULL,
  start_ms      INTEGER NOT NULL CHECK (start_ms >= 0),
  end_ms        INTEGER NOT NULL,
  word          TEXT NOT NULL,
  probability   REAL,
  is_filler     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (transcript_id, idx),
  CHECK (end_ms >= start_ms)
);

CREATE INDEX transcript_words_time ON transcript_words(transcript_id, start_ms);
```

No se guardan segmentos ni frases: se derivan de las palabras con
`groupWordsIntoPhrases()` (pausas, puntuación y longitud máxima). La misma función se
reutilizará para subtítulos en F4.

## Aritmética de texto (nueva, en `packages/shared`)

`packages/shared/src/transcript/` — todo funciones puras:

```ts
// Muletillas en español, normalizadas (minúsculas, sin tildes ni signos).
export const FILLER_WORDS = [
  'eh', 'ehh', 'em', 'emm', 'este', 'esto', 'o sea', 'bueno', 'pues',
  'vale', 'sabes', 'digamos', 'tipo', 'obviamente',
] as const;

normalizeWord(raw: string): string        // "Eh," → "eh"; "Éste" → "este"
isFillerWord(raw: string): boolean

groupWordsIntoPhrases(words, { maxChars: 90, maxGapMs: 600 }): Phrase[]
// corta en . ? ! … o en pausas; cada frase con sus índices y rango

selectionToRange(words, startIndex, endIndex, { paddingMs, sourceDurationMs }): Range | null
// rango inclusivo, padding acotado por las palabras vecinas (no se come el habla de al lado)

mergeFillerRanges(words, { gapMs: 250 }): Range[]
// agrupa muletillas contiguas; descarta lo que quede por debajo de MIN_CUT_MS
```

Reglas: índices fuera de rango, `end < start`, palabras solapadas o selección que deja
menos de `MIN_CUT_MS` se rechazan con 400. El padding nunca invade la palabra vecina.

## Worker de transcripción

`POST /v1/transcribe` (JSON, no multipart):

```jsonc
{ "path": "uploads/<id>/original.mp4", "language": "es" }
```

- Valida la ruta: relativa, sin `..`, dentro de `/data` y empezando por `uploads/`.
- Reutiliza el modelo cargado en memoria entre peticiones (una sola instancia).
- `word_timestamps=True`, `vad_filter=True`, `condition_on_previous_text=False`,
  `beam_size=5`, `initial_prompt` pidiendo transcribir literalmente las muletillas.
- Emite `{"type":"progress","progress":0-100,"stage":"tramo 12/40"}` por segmento y, al
  final, `{"type":"result","language":"es","durationMs":…,"words":[…]}`.
- Si el cliente corta la conexión, el generador se cancela y no se guarda nada a medias.
- Audio ausente o silencio total → resultado válido con 0 palabras (no es un error).

Cambios: `services/whisper/app/main.py` (endpoint y modelo), `app/transcribe.py` (lógica
pura: validación de ruta, serialización NDJSON, conversión de segmentos a palabras),
`services/whisper/Dockerfile` con etapa `test` para pytest.

## Servidor

- `services/whisper-client.ts`: `POST` con `fetch`, lee el flujo NDJSON, valida cada línea
  con zod, reporta progreso, aplica timeout configurable (`WHISPER_TIMEOUT_MS`, 30 min por
  defecto) y aborta con la señal del job.
- `services/transcribe.ts`: handler del job. Etapas `preparando` (2 %), `modelo` (5 %),
  `transcribiendo` (5-95 %), `guardando` (95-100 %). Guarda en una transacción y reemplaza
  la anterior. Sin carril de encoder.
- `db/transcripts.ts`: `insert/replace`, `byVideo`, `wordsByVideo`, `delete`.
- `services/jobs.ts`: registro de handlers con `pausable`; `pause` responde 409 para los no
  pausables. El resto no cambia.
- `services/projects.ts`: `addCutFromText()` y `removeFillers()` reutilizan la transacción
  y el snapshot de F2.
- `planStart`: si hay una transcripción en marcha, el siguiente job `transcribe` espera
  (`queued`) en vez de competir por la GPU.

## API

| Método y ruta | Uso |
|---|---|
| `POST /api/videos/:id/transcribe` | `{ language?, replace? }` → 202 `{ jobId }`; 409 si ya hay una en curso |
| `GET /api/videos/:id/transcript` | transcripción con frases y palabras; 404 si no hay |
| `DELETE /api/videos/:id/transcript` | borra la transcripción; los cortes siguen |
| `POST /api/projects/:id/cuts/from-text` | `{ startIndex, endIndex, paddingMs? }` → crea corte `text_selection` |
| `POST /api/projects/:id/cuts/from-fillers` | `{ wordIndexes? }` → cortes `filler` agrupados; omite rangos ya cubiertos |

Reglas:

- `from-text` valida índices contra la transcripción del vídeo del proyecto y la duración.
- `from-fillers` sin `wordIndexes` usa todas las muletillas; con índices, solo esas.
- Si el rango ya está cubierto por un corte del mismo tipo y payload, no se duplica: la
  respuesta indica `created` y `skipped`.
- Toda mutación deja versión y responde el `ProjectDetail` completo (igual que F2).

## UI

En el editor (`#/projects/:id`), nueva tarjeta **Transcripción**:

- Sin transcripción: botón **Transcribir** con el idioma (`es` / automático) y la barra de
  progreso del job; aviso de que corre en local.
- Con transcripción: frases con palabras; la palabra en curso se resalta al reproducir y
  al hacer clic se salta a su inicio.
- Selección por clic en la primera palabra y clic en la última (Esc cancela), con botón
  **Cortar selección**. Las palabras ya cortadas se pintan en rojo.
- Muletillas en ámbar y botón **Quitar muletillas (N)**; se omiten las que ya tienen corte.
- Buscador que resalta coincidencias y salta a la primera.
- La tarjeta convive con la timeline y la tabla de cortes existentes; sin transcripción,
  el resto del editor funciona igual.
- Componente nuevo `apps/web/src/components/transcript-panel.tsx`; lógica de selección en
  el componente, sin dependencias nuevas.

## Ficheros

```
packages/shared/src/transcript/words.ts              muletillas, normalización y frases
packages/shared/src/transcript/selection.ts          selección → rango, unión de muletillas
packages/shared/src/schemas/transcripts.ts           contratos zod (palabras, frases, NDJSON)
packages/shared/src/schemas/jobs.ts                  + 'transcribe'
apps/server/drizzle/0003_transcripts.sql
apps/server/src/db/transcripts.ts
apps/server/src/services/whisper-client.ts
apps/server/src/services/transcribe.ts
apps/server/src/services/jobs.ts                     handlers con `pausable`
apps/server/src/services/projects.ts                 from-text y from-fillers
apps/server/src/routes/{videos,projects}.ts
apps/web/src/components/transcript-panel.tsx
apps/web/src/pages/project-editor.tsx
apps/web/src/lib/api.ts
services/whisper/app/main.py
services/whisper/app/transcribe.py
services/whisper/test/test_transcribe.py
Makefile                                             `test-whisper` (etapa test de la imagen)
```

## Pruebas

- **Unitarias (toolbox, sin GPU)**
  - `isFillerWord`: mayúsculas, tildes, puntuación y falsos positivos (“este vídeo” sí es
    muletilla como muletilla aislada; “esto” también, “estupendo” no).
  - `groupWordsIntoPhrases`: puntuación, pausas largas y tope de caracteres.
  - `selectionToRange`: padding acotado por vecinos, índices invertidos y fuera de rango.
  - `mergeFillerRanges`: muletillas separadas por <250 ms y descarte por `MIN_CUT_MS`.
  - Cliente NDJSON: progreso, resultado, línea inválida, corte por aborto y timeout.
  - Job `transcribe` con cliente falso: guarda transcripción, reemplaza la anterior y
    respeta la cancelación.
  - `from-text` y `from-fillers`: rangos válidos, duplicados omitidos y snapshot por
    mutación.
- **Worker (pytest en la etapa `test` de la imagen)**
  - Validación de rutas (`../`, absoluta, fuera de `uploads/`).
  - Serialización NDJSON y conversión de segmentos a palabras, con un modelo falso.
- **Integración real (GPU, datos locales)**
  - Transcribir `~/VideoStudio/.../mono.mp4` (habla real, en local): palabras con tiempos
    crecientes, texto en español, progreso visible y job `done`.
  - Cancelar a mitad: job `cancelled`, sin transcripción parcial.
  - Seleccionar una frase → corte `text_selection` → duración de salida baja; deshacer con
    el historial de F2.
  - Quitar muletillas dos veces: la segunda no duplica cortes.
- **Manual**: `make dev`, transcribir, reproducir y comprobar el resaltado, cortar una
  frase y ver la timeline; recargar y comprobar que texto y cortes persisten.

## Riesgos

1. **VRAM de 4 GB**: `small` con `int8_float16` ya está probado; con `medium` puede no
   caber junto a NVENC. Se serializa una transcripción a la vez y el modelo es configurable.
2. **El worker lee `/data`**: si el bind cambia de ruta, hay que ajustar
   `WHISPER_DATA_DIR`. La validación de prefijo evita salir de `uploads/`.
3. **Cancelar no es instantáneo**: faster-whisper termina el segmento en curso (segundos).
   La UI muestra `cancelling` igual que en F1.
4. **Transcripciones largas**: 1 h de audio puede tardar varios minutos y ocupar ~1-2 MB en
   SQLite. Se mide en la verificación y se documenta; si molesta, en F4 se trocea por
   rangos de la EDL.
5. **Palabras con puntuación** (`¿vale?`, `…`): el normalizador debe limpiar signos sin
   perder la palabra original que se muestra y se busca.
6. **Pausa**: no disponible para transcripción por diseño; si más adelante se quiere,
   habría que mover el trabajo a un job asíncrono dentro del worker.

---

## Resultado (cerrado)

Implementado con faster-whisper `small` + `int8_float16` sobre la RTX 500 Ada y verificado
en la instancia real (`make up`):

- **Transcripción real**: habla sintética en español de 16,46 s → job `done` y 34 palabras,
  4 frases, `language: es`, timestamps crecientes; muletillas marcadas (`Bueno`, `este`,
  `O sea`, `Pues`, `Vale`, `esto`) y probabilidades por palabra.
- **Cortes por texto**: selección 9..15 → un corte `text_selection` 4320–7780 ms (padding
  80 ms acotado por los vecinos 4000 y 8220); salida 16455 → **12995 ms**. Repetir la
  selección → `created: 0, skipped: 1`; índice invertido → 400.
- **Muletillas**: primera pasada → 6 cortes agrupados (`O sea` 3540–4000 en uno); salida
  **10615 ms**. Segunda pasada → `created: 0, skipped: 6`; un índice no muletilla → 400.
- **Historial**: creación → corte por texto → muletillas (3 versiones encadenadas); la
  pasada que no crea cortes no añade versión.
- **Borrar transcripción**: 200; el proyecto conserva sus 7 cortes y la salida; `from-text`
  sin transcripción → 404.
- **Cancelación**: transcripción de 123 s cancelada al 24 % → `cancelling` → `cancelled`,
  sin transcripción parcial y con la transcripción anterior intacta.
- **Pausa**: `POST /jobs/:id/pause` sobre `transcribe` → 409 con pista para cancelar.
- **Audio sin voz**: `mono.mp4` (música/sin habla) da 0 palabras con `vad_filter`; sin VAD
  el modelo alucina la típica coletilla de subtítulos. Es el comportamiento correcto.
- **Original sin pista de audio**: job `done` con resultado válido de 0 palabras y
  duración 3000 ms (el worker inspecciona si hay stream de audio antes de cargar el modelo).
- **UI**: editor con tarjeta Transcripción (palabras rojas cubiertas por cortes, muletillas
  en ámbar, selección, buscador y botón `Quitar muletillas (N)`); captura revisada con
  Chrome headless.

**Incidencia resuelta**: PyAV 19 eliminó `metadata_errors` y faster-whisper 1.2 todavía
lo pasa; se fijó `av>=14,<19` en `services/whisper/pyproject.toml` (ver troubleshooting).

**Tests**: 87 en TypeScript (35 shared + 52 server; 19 nuevos de transcripción) + 12 en
pytest (`make test-whisper`). `make typecheck` y `make test` en verde.

Decisiones que se mantuvieron: una transcripción por vídeo reemplazable, NDJSON en
streaming sin job asíncrono en el worker, transcripción no pausable y una sola a la vez,
muletillas marcadas al guardar y siempre con acción explícita. Los datos sintéticos de la
verificación se borraron; la biblioteca queda como estaba (`mono.mp4`).
