-- ============================================================================
-- F4b: biblioteca de medios y overlays/anotaciones anclados a la EDL.
-- ============================================================================

CREATE TABLE media_assets (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  original_name TEXT NOT NULL,
  path          TEXT NOT NULL,
  thumb_path    TEXT NOT NULL,
  mime          TEXT NOT NULL,
  width         INTEGER NOT NULL CHECK (width > 0),
  height        INTEGER NOT NULL CHECK (height > 0),
  duration_ms   INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  size_bytes    INTEGER NOT NULL CHECK (size_bytes >= 0),
  sha256        TEXT NOT NULL UNIQUE,
  created_at    INTEGER NOT NULL
);

CREATE TABLE edl_overlays (
  id                     TEXT PRIMARY KEY,
  project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind                   TEXT NOT NULL CHECK (kind IN ('image', 'video', 'annotation')),
  media_id               TEXT REFERENCES media_assets(id) ON DELETE RESTRICT,
  label                  TEXT,
  anchor_kind            TEXT NOT NULL CHECK (anchor_kind IN ('words', 'time')),
  anchor_word_start_idx  INTEGER CHECK (anchor_word_start_idx IS NULL OR anchor_word_start_idx >= 0),
  anchor_word_end_idx    INTEGER CHECK (anchor_word_end_idx IS NULL OR anchor_word_end_idx >= 0),
  source_start_ms        INTEGER NOT NULL CHECK (source_start_ms >= 0),
  source_end_ms          INTEGER NOT NULL,
  config_json            TEXT NOT NULL,
  orphaned               INTEGER NOT NULL DEFAULT 0,
  orphan_reason          TEXT,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  CHECK (source_end_ms > source_start_ms),
  CHECK (
    (kind = 'annotation' AND media_id IS NULL) OR
    (kind IN ('image', 'video'))
  )
);

CREATE INDEX edl_overlays_project ON edl_overlays(project_id, source_start_ms);
CREATE INDEX edl_overlays_media ON edl_overlays(media_id);
