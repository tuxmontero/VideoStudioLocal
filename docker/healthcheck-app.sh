#!/usr/bin/env bash
set -euo pipefail
exec curl -fsS --max-time 4 "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null