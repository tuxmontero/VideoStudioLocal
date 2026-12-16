import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/client.js';

/**
 * Limpieza conservadora: solo toca temp/ (ficheros viejos), temporales de
 * exports, proxies huérfanos (vídeos que ya no existen) y filas de derivados
 * cuyo fichero falta. Nunca borra originales ni exportaciones finales.
 */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

const config = loadConfig();
const tempDir = join(config.DATA_DIR, 'temp');
let removedTemp = 0;

const isOld = (full: string): boolean => Date.now() - statSync(full).mtimeMs > MAX_AGE_MS;

if (existsSync(tempDir)) {
  for (const entry of readdirSync(tempDir, { withFileTypes: true })) {
    if ((entry.name === 'exports' || entry.name === 'recordings') && entry.isDirectory()) continue;
    const full = join(tempDir, entry.name);
    try {
      if (isOld(full)) {
        rmSync(full, { recursive: true, force: true });
        removedTemp += 1;
      }
    } catch {
      // Carrera con otro proceso: se ignora.
    }
  }
}

// Temporales de exports huérfanos (más de 24 h): nunca se toca exports/ final.
let removedExportTemp = 0;
const exportsTempDir = join(tempDir, 'exports');
if (existsSync(exportsTempDir)) {
  for (const entry of readdirSync(exportsTempDir, { withFileTypes: true })) {
    const full = join(exportsTempDir, entry.name);
    try {
      if (isOld(full)) {
        rmSync(full, { recursive: true, force: true });
        removedExportTemp += 1;
      }
    } catch {
      // Carrera con otro proceso: se ignora.
    }
  }
}

// Sesiones de grabación huérfanas (más de 24 h).
let removedRecordingsTemp = 0;
const recordingsTempDir = join(tempDir, 'recordings');
if (existsSync(recordingsTempDir)) {
  for (const entry of readdirSync(recordingsTempDir, { withFileTypes: true })) {
    const full = join(recordingsTempDir, entry.name);
    try {
      if (isOld(full)) {
        rmSync(full, { recursive: true, force: true });
        removedRecordingsTemp += 1;
      }
    } catch {
      // Carrera con otro proceso: se ignora.
    }
  }
}

let orphanProxiesRemoved = 0;
let proxiesMarkedMissing = 0;
let skipped = '';
const db = openDatabase(join(config.DATA_DIR, 'db', 'videostudio.db'));
const hasVideos = db
  .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='videos'")
  .get();

if (hasVideos) {
  const videoIds = new Set(
    (db.prepare('SELECT id FROM videos').all() as Array<{ id: string }>).map((row) => row.id),
  );

  // Directorios de proxies cuyo vídeo ya no existe en la biblioteca.
  const proxiesDir = join(config.DATA_DIR, 'proxies');
  if (existsSync(proxiesDir)) {
    for (const entry of readdirSync(proxiesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || videoIds.has(entry.name)) continue;
      try {
        rmSync(join(proxiesDir, entry.name), { recursive: true, force: true });
        orphanProxiesRemoved += 1;
      } catch {
        // Carrera con otro proceso: se ignora.
      }
    }
  }

  const hasDerivatives = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='video_derivatives'")
    .get();
  if (hasDerivatives) {
    const rows = db
      .prepare("SELECT video_id, kind, path FROM video_derivatives WHERE kind = 'proxy'")
      .all() as Array<{ video_id: string; kind: string; path: string }>;
    for (const row of rows) {
      const full = join(config.DATA_DIR, row.path);
      if (!existsSync(full)) {
        db.prepare("DELETE FROM video_derivatives WHERE video_id = ? AND kind = 'proxy'").run(
          row.video_id,
        );
        proxiesMarkedMissing += 1;
      }
    }
  }
} else {
  skipped = 'La tabla videos aún no existe (llega en F1); nada que limpiar en proxies.';
}
db.close();

console.log(
  JSON.stringify(
    {
      ok: true,
      removedTemp,
      removedExportTemp,
      removedRecordingsTemp,
      orphanProxiesRemoved,
      proxiesMarkedMissing,
      skipped,
    },
    null,
    2,
  ),
);
