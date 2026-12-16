-- ============================================================================
-- F2: proyectos, EDL, silencios e historial.
-- La EDL son cortes (source time); los segmentos se derivan con deriveTimeline().
-- ============================================================================

-- ---------------------------------------------------------------------------
-- jobs: añadir el estado 'paused' y paused_at. SQLite no permite cambiar un
-- CHECK, así que se recrea la tabla copiando las filas (migración segura: no
-- hay otras tablas que referencien jobs todavía).
-- ---------------------------------------------------------------------------
CREATE TABLE jobs_new (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL,
  video_id     TEXT REFERENCES videos(id) ON DELETE CASCADE,
  status       TEXT NOT NULL CHECK (status IN
                 ('queued', 'running', 'paused', 'done', 'error', 'cancelled', 'interrupted')),
  lane         TEXT,
  progress     REAL NOT NULL DEFAULT 0,
  stage        TEXT,
  error        TEXT,
  payload_json TEXT,
  created_at   INTEGER NOT NULL,
  started_at   INTEGER,
  finished_at  INTEGER,
  paused_at    INTEGER
);

INSERT INTO jobs_new
  (id, type, video_id, status, lane, progress, stage, error, payload_json,
   created_at, started_at, finished_at)
SELECT id, type, video_id, status, lane, progress, stage, error, payload_json,
       created_at, started_at, finished_at
FROM jobs;

DROP TABLE jobs;
ALTER TABLE jobs_new RENAME TO jobs;
CREATE INDEX jobs_status_created ON jobs(status, created_at);

-- ---------------------------------------------------------------------------
-- Proyectos: un monólogo = una toma = un proyecto.
-- ---------------------------------------------------------------------------
CREATE TABLE projects (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  video_id       TEXT NOT NULL UNIQUE REFERENCES videos(id) ON DELETE CASCADE,
  silence_preset TEXT NOT NULL DEFAULT 'normal'
                   CHECK (silence_preset IN ('soft', 'normal', 'aggressive')),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

-- Fuente de verdad de la edición, en milisegundos del original.
CREATE TABLE edl_cuts (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_in_ms  INTEGER NOT NULL CHECK (source_in_ms >= 0),
  source_out_ms INTEGER NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,
  reason        TEXT NOT NULL CHECK (reason IN
                  ('silence', 'filler', 'retake', 'manual', 'text_selection')),
  payload_json  TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  CHECK (source_out_ms > source_in_ms)
);

CREATE INDEX edl_cuts_project_in ON edl_cuts(project_id, source_in_ms);

-- Historial inmutable: una foto de los cortes por mutación.
CREATE TABLE edl_versions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id     TEXT REFERENCES edl_versions(id),
  snapshot_json TEXT NOT NULL,
  label         TEXT,
  created_at    INTEGER NOT NULL
);

CREATE INDEX edl_versions_project ON edl_versions(project_id, created_at DESC);

-- Una pasada de detección. Los rangos NO son cortes hasta que se aplican.
CREATE TABLE silence_detections (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  job_id         TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  preset         TEXT NOT NULL,
  params_json    TEXT NOT NULL,
  ranges_json    TEXT NOT NULL,
  mean_volume_db REAL,
  applied_at     INTEGER,
  created_at     INTEGER NOT NULL
);

CREATE INDEX silence_detections_project ON silence_detections(project_id, created_at DESC);