-- ============================================================================
-- F4: ajustes de salida (subtitulos + audio), estilos guardados y exports.
-- ============================================================================

CREATE TABLE subtitle_styles (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  style_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Ajustes de salida por proyecto (1:1). Sin fila = valores por defecto.
CREATE TABLE project_output_settings (
  project_id          TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  subtitles_enabled   INTEGER NOT NULL DEFAULT 0,
  subtitle_style_json TEXT NOT NULL,
  audio_json          TEXT NOT NULL,
  updated_at          INTEGER NOT NULL
);

CREATE TABLE exports (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  job_id      TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  status      TEXT NOT NULL CHECK (status IN
                ('queued', 'running', 'paused', 'done', 'error', 'cancelled', 'interrupted')),
  progress    REAL NOT NULL DEFAULT 0,
  stage       TEXT,
  encoder     TEXT,
  lane        TEXT,
  file_path   TEXT,
  size_bytes  INTEGER,
  duration_ms INTEGER,
  params_json TEXT NOT NULL,
  error       TEXT,
  created_at  INTEGER NOT NULL,
  started_at  INTEGER,
  finished_at INTEGER
);

CREATE INDEX exports_project ON exports(project_id, created_at DESC);
