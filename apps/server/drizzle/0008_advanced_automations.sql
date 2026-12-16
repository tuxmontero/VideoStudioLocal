-- ============================================================================
-- F7: ajustes avanzados de composicion y automatizaciones.
-- ============================================================================

ALTER TABLE project_output_settings ADD COLUMN advanced_json TEXT;

CREATE TABLE project_automations (
  project_id  TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  config_json TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE watch_imports (
  id           TEXT PRIMARY KEY,
  path         TEXT NOT NULL,
  mtime_ms     INTEGER NOT NULL,
  size_bytes   INTEGER NOT NULL,
  video_id     TEXT REFERENCES videos(id) ON DELETE SET NULL,
  status       TEXT NOT NULL CHECK (status IN ('ingested', 'duplicate', 'error')),
  error        TEXT,
  created_at   INTEGER NOT NULL,
  UNIQUE (path, mtime_ms, size_bytes)
);

CREATE INDEX watch_imports_created ON watch_imports(created_at DESC);
