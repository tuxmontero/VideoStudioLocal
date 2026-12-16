import { createInterface } from 'node:readline/promises';
import { join } from 'node:path';
import { stdin, stdout } from 'node:process';
import { loadConfig } from '../config.js';
import { openDatabase } from '../db/client.js';

/**
 * REPL SQL mínimo sobre la base de datos (no requiere sqlite3 en la imagen).
 * Comandos: .tables  .schema  .exit
 */
const config = loadConfig();
const db = openDatabase(join(config.DATA_DIR, 'db', 'videostudio.db'));
const rl = createInterface({ input: stdin, output: stdout });

console.log(`SQLite: ${join(config.DATA_DIR, 'db', 'videostudio.db')}`);
console.log('Comandos: .tables  .schema  .exit\n');

for (;;) {
  const line = (await rl.question('sql> ')).trim();
  if (!line) continue;
  if (line === '.exit' || line === '.quit') break;
  if (line === '.tables') {
    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>;
    console.log(rows.map((row) => row.name).join('  '));
    continue;
  }
  if (line === '.schema') {
    const rows = db
      .prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ sql: string }>;
    console.log(rows.map((row) => `${row.sql};`).join('\n\n'));
    continue;
  }
  try {
    const statement = db.prepare(line);
    if (statement.reader) {
      console.table(statement.all());
    } else {
      console.log(statement.run());
    }
  } catch (error) {
    console.error(String(error));
  }
}

rl.close();
db.close();