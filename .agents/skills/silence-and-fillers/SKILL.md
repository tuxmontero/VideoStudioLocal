---
name: silence-and-fillers
description: Detección de silencios con silencedetect, padding, presets suave/normal/agresivo, muletillas en español y detección de tomas falsas/repetidas. Úsala al implementar o ajustar cortes automáticos.
---

# Silencios, muletillas y tomas falsas

## Detección de silencios

```bash
ffmpeg -hide_banner -nostats -i entrada.mp4 \
  -af silencedetect=noise=-35dB:d=0.45 -f null - 2>&1 \
  | grep -E 'silence_(start|end)'
```

Parseo: empareja `silence_start: X` con `silence_end: Y | silence_duration: Z`. Si el vídeo termina en silencio, `silence_end` puede faltar: usa la duración del vídeo (ffprobe) como cierre.

## Presets (puntos de partida, siempre revisables)

| Preset | noise | duración mínima | padding |
|---|---|---|---|
| Suave | -40 dB | 0.70 s | 150 ms |
| Normal | -35 dB | 0.45 s | 100 ms |
| Agresivo | -30 dB | 0.30 s | 60 ms |

El padding se aplica **al crear el corte**: `sourceIn = silenceStart + padding`, `sourceOut = silenceEnd - padding`. Si el resultado queda vacío o negativo, descarta ese corte.

## Muletillas en español

Lista por defecto (configurable en presets): `eh`, `ehh`, `em`, `emm`, `este`, `esto`, `o sea`, `bueno`, `pues`, `¿vale?`, `¿sabes?`, `digamos`, `tipo`, `obviamente`.

- Se detectan sobre las palabras transcritas (`transcript_words.is_filler`).
- Se marcan en la timeline y se eliminan en bloque o una a una.
- El prompt de Whisper debe pedir explícitamente **transcribir** las muletillas, no limpiarlas:

```
Transcribe literalmente en español. NO omitas muletillas ni repeticiones:
conserva "eh", "em", "este", "o sea", "bueno", "pues" tal como se dicen.
No corrigas gramática ni puntuación del hablante.
```

## Tomas falsas / frases repetidas

- Compara ventanas de 12–25 palabras con similitud de tokens (Jaccard o Levenshtein normalizado) dentro de ±90 s.
- Similitud ≥ 0.72 → propone conservar la **última** versión y cortar las anteriores.
- Es una **sugerencia**: se pinta en la timeline y se acepta o descarta. Nunca se aplica sola.

## Reglas

- La detección no modifica la EDL: crea cortes con `reason: 'silence' | 'filler' | 'retake'` y `payload_json` con los parámetros usados.
- Todo corte es reversible (booleano `enabled`).
- Un corte nunca debe dejar menos de ~120 ms de audio: sonaría a chasquido.

## Errores típicos

- Usar `-af silencedetect` sin `-nostats` y parsear la barra de progreso.
- Umbral fijo en dB sin normalizar antes: un micro bajo produce "todo silencio". Si el nivel medio es muy bajo, normaliza el análisis, no el original.
- Cortar sin padding y oír clics en las consonantes.