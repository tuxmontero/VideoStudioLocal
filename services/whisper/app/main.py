"""Worker de transcripción de Video Studio.

Transcribe un original con faster-whisper y devuelve NDJSON en streaming:
eventos `progress` por segmento y un `result` final con timestamps por palabra.
"""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any, Iterator

from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from .transcribe import (
    INITIAL_PROMPT,
    InvalidPathError,
    inspect_audio,
    ndjson,
    resolve_upload_path,
    transcribe_events,
)

VERSION = "0.2.0"
MODEL = os.environ.get("WHISPER_MODEL", "small")
COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE", "int8_float16")
MODEL_DIR = Path(os.environ.get("WHISPER_MODEL_DIR", "/models/whisper"))
DATA_DIR = Path(os.environ.get("WHISPER_DATA_DIR", "/data"))

app = FastAPI(title="Video Studio whisper worker", version=VERSION)

_model: Any = None
_model_lock = threading.Lock()


def cuda_device_count() -> int:
    """Devuelve 0 si CTranslate2 no puede inicializar CUDA (no es fatal)."""
    try:
        import ctranslate2

        return int(ctranslate2.get_cuda_device_count())
    except Exception:  # noqa: BLE001 - el worker debe responder aunque CUDA falle
        return 0


def installed_models() -> list[str]:
    if not MODEL_DIR.is_dir():
        return []
    return sorted(entry.name for entry in MODEL_DIR.iterdir() if entry.is_dir())


def get_model() -> Any:
    """Carga el modelo una sola vez y lo reutiliza entre peticiones."""
    global _model
    if _model is not None:
        return _model
    with _model_lock:
        if _model is not None:
            return _model
        from faster_whisper import WhisperModel

        device = "cuda" if cuda_device_count() > 0 else "cpu"
        compute = COMPUTE_TYPE if device == "cuda" else "int8"
        MODEL_DIR.mkdir(parents=True, exist_ok=True)
        _model = WhisperModel(
            MODEL,
            device=device,
            compute_type=compute,
            download_root=str(MODEL_DIR),
        )
        return _model


@app.get("/health")
def health() -> dict[str, object]:
    cuda = cuda_device_count()
    return {
        "status": "ok",
        "version": VERSION,
        "model": MODEL,
        "compute_type": COMPUTE_TYPE,
        "cuda_devices": cuda,
        "device": "cuda" if cuda > 0 else "cpu",
        "models_dir": str(MODEL_DIR),
        "models": installed_models(),
    }


@app.get("/v1/status")
def status() -> dict[str, object]:
    return health()


class TranscribeRequest(BaseModel):
    path: str = Field(min_length=1)
    language: str | None = None
    model: str | None = None


def _stream(request: TranscribeRequest) -> Iterator[str]:
    try:
        audio_path = resolve_upload_path(DATA_DIR, request.path)
    except InvalidPathError as error:
        yield ndjson({"type": "error", "error": str(error)})
        return

    language = None if request.language in (None, "", "auto") else request.language
    model_name = request.model or MODEL

    try:
        has_audio, file_duration_ms = inspect_audio(audio_path)
    except Exception as error:  # noqa: BLE001 - archivo ilegible: error como evento
        yield ndjson({"type": "error", "error": str(error) or "No se pudo leer el original"})
        return

    if not has_audio:
        yield ndjson(
            {
                "type": "result",
                "language": language or "es",
                "model": model_name,
                "durationMs": file_duration_ms,
                "words": [],
            }
        )
        return

    yield ndjson({"type": "progress", "progress": 1, "stage": "modelo"})
    try:
        model = get_model()
        segments, info = model.transcribe(
            str(audio_path),
            language=language,
            beam_size=5,
            word_timestamps=True,
            vad_filter=True,
            condition_on_previous_text=False,
            initial_prompt=INITIAL_PROMPT,
        )
        duration_ms = max(0, int(round(float(getattr(info, "duration", 0.0)) * 1000)))
        detected = getattr(info, "language", None) or language or "es"
        for line in transcribe_events(
            segments,
            duration_ms=duration_ms,
            language=str(detected),
            model=model_name,
        ):
            yield ndjson(line)
    except Exception as error:  # noqa: BLE001 - el flujo ya está abierto: error como evento
        yield ndjson({"type": "error", "error": str(error) or "Fallo del modelo"})


@app.post("/v1/transcribe")
def transcribe(request: TranscribeRequest) -> StreamingResponse:
    return StreamingResponse(
        _stream(request),
        media_type="application/x-ndjson",
        headers={"cache-control": "no-store", "x-accel-buffering": "no"},
    )