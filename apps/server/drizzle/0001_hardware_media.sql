-- ============================================================================
-- F1: hardware, planificador de encoders, subida y proxies.
-- Los originales son inmutables: `videos.original_path` es relativo a DATA_DIR.
-- ============================================================================

CREATE TABLE hardware_probes (
  id             TEXT PRIMARY KEY,
  probed_at      INTEGER NOT NULL,
  ffmpeg_version TEXT,
  gpu_name       TEXT,
  gpu_driver     TEXT,
  gpu_memory_mb  INTEGER,
  summary_json   TEXT NOT NULL,
  raw_json       TEXT
);

CREATE TABLE hardware_encoders (
  probe_id TEXT NOT NULL REFERENCES hardware_probes(id) ON DELETE CASCADE,
  encoder  TEXT NOT NULL,
  device   TEXT NOT NULL DEFAULT '',
  lane     TEXT NOT NULL CHECK (lane IN ('nvenc', 'qsv', 'vaapi', 'cpu')),
  status   TEXT NOT NULL CHECK (status IN ('ok', 'fail')),
  error    TEXT,
  PRIMARY KEY (probe_id, encoder, device)
);

CREATE TABLE encoder_lanes (
  lane        TEXT PRIMARY KEY CHECK (lane IN ('nvenc', 'qsv', 'vaapi', 'cpu')),
  concurrency INTEGER NOT NULL CHECK (concurrency >= 0),
  enabled     INTEGER NOT NULL DEFAULT 1,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE videos (
  id            TEXT PRIMARY KEY,
  original_path TEXT NOT NULL,
  original_name TEXT NOT NULL,
  sha256        TEXT NOT NULL UNIQUE,
  size_bytes    INTEGER NOT NULL,
  duration_ms   INTEGER,
  width         INTEGER,
  height        INTEGER,
  fps           REAL,
  video_codec   TEXT,
  audio_codec   TEXT,
  rotation      INTEGER NOT NULL DEFAULT 0,
  probe_json    TEXT,
  status        TEXT NOT NULL DEFAULT 'ready',
  created_at    INTEGER NOT NULL
);

CREATE TABLE video_derivatives (
  video_id   TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('proxy', 'thumbnail', 'waveform')),
  path       TEXT NOT NULL,
  width      INTEGER,
  height     INTEGER,
  size_bytes INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (video_id, kind)
);

CREATE TABLE jobs (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL,
  video_id     TEXT REFERENCES videos(id) ON DELETE CASCADE,
  status       TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'error', 'cancelled', 'interrupted')),
  lane         TEXT,
  progress     REAL NOT NULL DEFAULT 0,
  stage        TEXT,
  error        TEXT,
  payload_json TEXT,
  created_at   INTEGER NOT NULL,
  started_at   INTEGER,
  finished_at  INTEGER
);

CREATE INDEX jobs_status_created ON jobs(status, created_at);

INSERT INTO encoder_lanes (lane, concurrency, enabled, updated_at) VALUES
  ('nvenc', 2, 1, unixepoch() * 1000),
  ('qsv',   1, 1, unixepoch() * 1000),
  ('vaapi', 1, 1, unixepoch() * 1000),
  ('cpu',   1, 1, unixepoch() * 1000);