# syntax=docker/dockerfile:1.7
# ============================================================================
# Worker de transcripción: faster-whisper (CTranslate2) sobre CUDA + cuDNN 9.
# ============================================================================
FROM nvidia/cuda:12.6.3-cudnn-runtime-ubuntu24.04 AS base

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HOME=/models/hf \
    XDG_CACHE_HOME=/models/cache \
    PATH=/opt/venv/bin:$PATH

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-venv python3-pip gosu tini ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir --upgrade pip

WORKDIR /app
COPY services/whisper/pyproject.toml ./
COPY services/whisper/app ./app
RUN /opt/venv/bin/pip install --no-cache-dir .

COPY services/whisper/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# --- Etapa de tests (sin GPU): make test-whisper ---------------------------
FROM base AS test
RUN /opt/venv/bin/pip install --no-cache-dir pytest
COPY services/whisper/test ./test
CMD ["/opt/venv/bin/pytest", "-q", "test"]

# --- Runtime ----------------------------------------------------------------
FROM base AS runtime
EXPOSE 8000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/usr/local/bin/entrypoint.sh"]
