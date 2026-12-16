import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './client.js';

/** Carpeta de migraciones por defecto, relativa al paquete compilado. */
export function defaultMigrationsDir(): string {
  return fileURLToPath(new URL('../../drizzle', import.meta.url));
}

export interface MigrationResult {
  applied: string[];
  total: number;
}

/**
 * Aplica en orden alfabético los `.sql` de `dir` que no estén registrados.
 * Cada migración corre en su propia transacción.
 */
export function runMigrations(db: Db, dir: string = defaultMigrationsDir()): MigrationResult {
  db.exec(
    'CREATE TABLE IF NOT EXISTS __migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)',
  );

  const files = readdirSync(dir).filter((file) => file.endsWith('.sql')).sort();
  const done = new Set(
    (db.prepare('SELECT name FROM __migrations').all() as Array<{ name: string }>).map(
      (row) => row.name,
    ),
  );

  const applied: string[] = [];
  const record = db.prepare('INSERT INTO __migrations (name, applied_at) VALUES (?, ?)');

  for (const file of files) {
    if (done.has(file)) continue;
    const sql = readFileSync(join(dir, file), 'utf8');
    const apply = db.transaction(() => {
      db.exec(sql);
      record.run(file, Date.now());
    });
    apply();
    applied.push(file);
  }

  return { applied, total: files.length };
}