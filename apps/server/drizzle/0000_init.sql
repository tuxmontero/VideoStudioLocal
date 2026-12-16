-- F0: esquema mínimo. Las tablas de vídeo, EDL, jobs y proveedores de IA
-- llegan en sus fases (F1, F2, F6) como nuevas migraciones.

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO settings (key, value_json, updated_at)
VALUES ('schema.version', '{"version":0}', CAST(strftime('%s','now') AS INTEGER) * 1000);