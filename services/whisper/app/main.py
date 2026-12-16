"""Worker de transcripción de Video Studio.

F0: expone salud y estado del modelo. La transcripción con timestamps por
palabra (faster-whisper) se implementa en F3 sobre la misma cola de trabajos.
"""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, HTTPException

VERSION = "0.1.0"
MODEL = os.environ.get("WHISPER_MODEL", "small")
COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE", "int8_float16")
MODEL_DIR = Path(os.environ.get("WHISPER_MODEL_DIR", "/models/whisper"))

app = FastAPI(title="Video Studio whisper worker", version=VERSION)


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


@app.post("/v1/transcribe")
def transcribe() -> None:
    raise HTTPException(
        status_code=501,
        detail="La transcripción se implementa en la fase F3 (faster-whisper con timestamps por palabra).",
    )