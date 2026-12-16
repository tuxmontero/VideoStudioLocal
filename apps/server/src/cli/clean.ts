import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/client.js';

/**
 * Limpieza conservadora: solo toca temp/ (ficheros viejos) y proxies cuyo
 * vídeo ya no existe. Nunca borra originales ni exportaciones.
 */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

const config = loadConfig();
const tempDir = join(config.DATA_DIR, 'temp');
let removedTemp = 0;

for (const entry of readdirSync(tempDir, { withFileTypes: true })) {
  const full = join(tempDir, entry.name);
  try {
    if (Date.now() - statSync(full).mtimeMs > MAX_AGE_MS) {
      rmSync(full, { recursive: true, force: true });
      removedTemp += 1;
    }
  } catch {
    // Carrera con otro proceso: se ignora.
  }
}

let removedProxies = 0;
let skipped = '';
const db = openDatabase(join(config.DATA_DIR, 'db', 'videostudio.db'));
const hasVideos = db
  .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='videos'")
  .get();

if (hasVideos) {
  const rows = db.prepare('SELECT id, proxy_path FROM videos WHERE proxy_path IS NOT NULL').all() as Array<{
    id: string;
    proxy_path: string;
  }>;
  for (const row of rows) {
    const full = join(config.DATA_DIR, 'proxies', row.proxy_path);
    try {
      statSync(full);
    } catch {
      db.prepare('UPDATE videos SET proxy_path = NULL, proxy_status = ? WHERE id = ?').run(
        'missing',
        row.id,
      );
      removedProxies += 1;
    }
  }
} else {
  skipped = 'La tabla videos aún no existe (llega en F1); nada que limpiar en proxies.';
}
db.close();

console.log(
  JSON.stringify({ ok: true, removedTemp, proxiesMarkedMissing: removedProxies, skipped }, null, 2),
);