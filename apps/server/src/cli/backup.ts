import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/client.js';

/**
 * Backup consistente: snapshot SQLite (API de backup, no copia de ficheros),
 * export JSON de los metadatos y tar.gz. Los medios grandes no se incluyen.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupsDir = join(config.DATA_DIR, 'backups');
  const workDir = join(config.DATA_DIR, 'temp', `backup-${stamp}`);
  mkdirSync(backupsDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });

  const dbPath = join(config.DATA_DIR, 'db', 'videostudio.db');
  const db = openDatabase(dbPath);
  await db.backup(join(workDir, 'videostudio.db'));

  const tables = (
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>
  ).map((row) => row.name);

  const dump: Record<string, unknown> = { exportedAt: new Date().toISOString(), tables: {} };
  for (const table of tables) {
    if (table === '__migrations') continue;
    const rows = db.prepare(`SELECT * FROM "${table.replace(/"/g, '""')}"`).all();
    (dump.tables as Record<string, unknown>)[table] = rows;
  }
  writeFileSync(join(workDir, 'metadata.json'), JSON.stringify(dump, null, 2));
  db.close();

  const archive = join(backupsDir, `videostudio-${stamp}.tar.gz`);
  const result = spawnSync('tar', ['-czf', archive, '-C', workDir, '.'], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error('tar falló al crear el archivo de backup');

  const sizeMb = (statSync(archive).size / 1024 / 1024).toFixed(1);
  console.log(
    JSON.stringify(
      {
        ok: true,
        archive,
        sizeMb: Number(sizeMb),
        tables: tables.length,
        backups: readdirSync(backupsDir).length,
        hint: 'Copia este .tar.gz fuera de la máquina cuando quieras.',
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});