"""Lógica pura del worker de transcripción.

Separada de FastAPI a propósito: rutas, serialización NDJSON y conversión de
segmentos se pueden probar con un modelo falso y sin GPU.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterable, Iterator

ALLOWED_PREFIX = "uploads"
INITIAL_PROMPT = (
    "Transcribe literalmente en español, incluidas las muletillas "
    "(eh, em, este, o sea, bueno, pues, vale) y sin corregir la gramática."
)


class InvalidPathError(ValueError):
    """La ruta no es un original dentro de /data/uploads."""


def resolve_upload_path(data_dir: Path, relative: str) -> Path:
    """Resuelve una ruta relativa dentro de `data_dir/uploads` y falla si se sale."""
    if not relative or "\x00" in relative:
        raise InvalidPathError("Ruta vacía o con bytes nulos.")

    candidate = Path(relative)
    if candidate.is_absolute():
        raise InvalidPathError("La ruta debe ser relativa a /data.")
    parts = [part for part in candidate.parts if part not in ("", ".")]
    if any(part == ".." for part in parts):
        raise InvalidPathError("La ruta no puede contener '..'.")
    if not parts or parts[0] != ALLOWED_PREFIX:
        raise InvalidPathError("Solo se leen originales dentro de uploads/.")

    base = data_dir.resolve()
    resolved = (base / candidate).resolve()
    if base != resolved and base not in resolved.parents:
        raise InvalidPathError("La ruta se sale del directorio de datos.")
    if not resolved.is_file():
        raise InvalidPathError("El original no existe dentro de /data.")
    return resolved


def inspect_audio(path: Path) -> tuple[bool, int]:
    """Devuelve (tiene_audio, duración_ms) del fichero.

    Un vídeo sin pista de audio no es un error: el worker responde con una
    transcripción vacía en lugar de fallar al decodificar.
    """
    import av

    with av.open(str(path), mode="r") as container:
        has_audio = any(stream.type == "audio" for stream in container.streams)
        duration = container.duration
        if duration:
            return has_audio, max(0, int(round(duration / 1000)))
        for stream in container.streams:
            if stream.duration and stream.time_base:
                return has_audio, max(
                    0, int(round(float(stream.duration * stream.time_base) * 1000))
                )
    return has_audio, 0


def ndjson(event: dict[str, Any]) -> str:
    """Una línea NDJSON por evento, sin escapar acentos."""
    return json.dumps(event, ensure_ascii=False, separators=(",", ":")) + "\n"


def _word_payload(word: str, start: float, end: float, probability: float | None) -> dict[str, Any] | None:
    text = (word or "").strip()
    if not text:
        return None
    start_ms = max(0, int(round(start * 1000)))
    end_ms = max(start_ms, int(round(end * 1000)))
    payload: dict[str, Any] = {"startMs": start_ms, "endMs": end_ms, "word": text}
    if probability is not None:
        payload["probability"] = max(0.0, min(1.0, float(probability)))
    else:
        payload["probability"] = None
    return payload


def words_from_segment(segment: Any) -> list[dict[str, Any]]:
    """Convierte un segmento de faster-whisper en palabras con tiempos.

    Si el modelo no devuelve `words` (no debería con `word_timestamps=True`), se
    usa el segmento completo: peor granularidad, nunca se pierde texto.
    """
    words: list[dict[str, Any]] = []
    segment_words = getattr(segment, "words", None)
    if segment_words:
        for item in segment_words:
            payload = _word_payload(
                getattr(item, "word", ""),
                float(getattr(item, "start", 0.0)),
                float(getattr(item, "end", 0.0)),
                getattr(item, "probability", None),
            )
            if payload:
                words.append(payload)
        if words:
            return words

    payload = _word_payload(
        getattr(segment, "text", ""),
        float(getattr(segment, "start", 0.0)),
        float(getattr(segment, "end", 0.0)),
        getattr(segment, "avg_logprob", None),
    )
    return [payload] if payload else []


def transcribe_events(
    segments: Iterable[Any],
    *,
    duration_ms: int,
    language: str,
    model: str,
) -> Iterator[dict[str, Any]]:
    """Convierte la salida perezosa del modelo en eventos NDJSON.

    Avanza segmento a segmento: cancelar la petición cierra el generador y
    faster-whisper deja de transcribir. El resultado solo existe al final.
    """
    words: list[dict[str, Any]] = []
    for index, segment in enumerate(segments, start=1):
        words.extend(words_from_segment(segment))
        if duration_ms > 0:
            end_ms = max(0.0, float(getattr(segment, "end", 0.0)) * 1000.0)
            progress = max(5.0, min(95.0, end_ms / duration_ms * 100.0))
        else:
            progress = 95.0
        yield {
            "type": "progress",
            "progress": round(progress, 1),
            "stage": f"tramo {index}",
        }

    yield {
        "type": "result",
        "language": language,
        "model": model,
        "durationMs": duration_ms,
        "words": words,
    }