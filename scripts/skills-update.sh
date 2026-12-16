#!/usr/bin/env bash
# ============================================================================
# skills-update.sh — actualiza las skills públicas VENDORIZADAS.
# Requiere red y confirmación explícita. Nunca deja symlinks hacia fuera del repo.
# ============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

export DISABLE_TELEMETRY=1
export DO_NOT_TRACK=1

if ! command -v npx >/dev/null 2>&1; then
  echo "ERROR: npx no está disponible. Usa: make toolbox-shell" >&2
  exit 1
fi

if [ "${1:-}" != "--yes" ]; then
  echo "Esto descargará las skills públicas desde GitHub y modificará .agents/skills/."
  echo "Después se revisan y se convierten los symlinks en copias reales."
  read -r -p "¿Continuar? [y/N] " reply
  case "$reply" in y|Y|yes|YES) ;; *) echo "Cancelado."; exit 0 ;; esac
fi

SKILLS=(
  "remotion-dev/skills"
  "shadcn/ui"
  "vercel-labs/agent-skills --skill vercel-react-best-practices"
  "digitalsamba/claude-code-video-toolkit --skill ffmpeg"
  "affaan-m/everything-claude-code --skill video-editing"
  "affaan-m/everything-claude-code --skill docker-patterns"
  "vercel-labs/skills --skill find-skills"
)

for entry in "${SKILLS[@]}"; do
  echo ""
  echo "── npx skills add ${entry}"
  # shellcheck disable=SC2086
  if ! npx --yes skills add ${entry} --dir .agents/skills; then
    echo "AVISO: falló '${entry}'. Revisa el nombre con 'npx skills list <repo>' y actualiza skills-lock.json." >&2
  fi
done

echo ""
echo "── Normalizando enlaces (nunca hacia fuera del repo)…"
python3 - <<'PY'
import os, pathlib, shutil
root = pathlib.Path(".agents/skills").resolve()
for p in root.rglob("*"):
    if p.is_symlink():
        target = p.resolve()
        if root not in target.parents and target != root:
            print(f"  copiando desde fuera del repo: {p} -> {target}")
            tmp = p.with_suffix(".tmpcopy")
            if target.is_dir():
                shutil.copytree(target, tmp); p.unlink(); tmp.rename(p)
            else:
                shutil.copy2(target, tmp); p.unlink(); tmp.rename(p)
PY

echo ""
echo "── Cambios pendientes:"
git status --short .agents skills-lock.json 2>/dev/null || true
git --no-pager diff --stat -- .agents skills-lock.json 2>/dev/null || true
echo ""
echo "Revisa cada SKILL.md y sus scripts (docs/skills.md) antes de commitear."
echo "Para descartar:  git checkout -- .agents && git checkout -- skills-lock.json"