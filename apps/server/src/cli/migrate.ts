import { loadConfig } from '../config.js';
import { openDatabase } from '../db/client.js';
import { defaultMigrationsDir, runMigrations } from '../db/migrate.js';
import { join } from 'node:path';

const config = loadConfig();
const db = openDatabase(join(config.DATA_DIR, 'db', 'videostudio.db'));
const result = runMigrations(db, config.MIGRATIONS_DIR ?? defaultMigrationsDir());
db.close();
console.log(
  result.applied.length === 0
    ? `Sin migraciones pendientes (${result.total} aplicadas previamente).`
    : `Aplicadas ${result.applied.length} migraciones: ${result.applied.join(', ')}`,
);