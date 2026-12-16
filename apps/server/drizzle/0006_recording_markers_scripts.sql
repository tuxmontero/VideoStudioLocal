-- ============================================================================
-- F5: marcadores de grabación/edición y guiones del teleprompter.
-- ============================================================================

CREATE TABLE markers (
  id         TEXT PRIMARY KEY,
  video_id   TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('retake', 'note', 'highlight')),
  time_ms    INTEGER NOT NULL CHECK (time_ms >= 0),
  end_ms     INTEGER,
  note       TEXT,
  created_at INTEGER NOT NULL,
  CHECK (end_ms IS NULL OR end_ms > time_ms)
);

CREATE INDEX markers_video ON markers(video_id, time_ms);

CREATE TABLE teleprompter_scripts (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
