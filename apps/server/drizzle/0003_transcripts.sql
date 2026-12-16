-- ============================================================================
-- F3: transcripciones con timestamps por palabra.
-- Una transcripción por vídeo (reemplazable); las palabras están en source time.
-- ============================================================================

CREATE TABLE transcripts (
  id          TEXT PRIMARY KEY,
  video_id    TEXT NOT NULL UNIQUE REFERENCES videos(id) ON DELETE CASCADE,
  language    TEXT NOT NULL,
  model       TEXT NOT NULL,
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  word_count  INTEGER NOT NULL CHECK (word_count >= 0),
  text        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

-- Una fila por palabra. `idx` es global y estable: la UI selecciona por índice.
CREATE TABLE transcript_words (
  transcript_id TEXT NOT NULL REFERENCES transcripts(id) ON DELETE CASCADE,
  idx           INTEGER NOT NULL CHECK (idx >= 0),
  start_ms      INTEGER NOT NULL CHECK (start_ms >= 0),
  end_ms        INTEGER NOT NULL,
  word          TEXT NOT NULL,
  probability   REAL,
  is_filler     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (transcript_id, idx),
  CHECK (end_ms >= start_ms)
);

CREATE INDEX transcript_words_time ON transcript_words(transcript_id, start_ms);
CREATE INDEX transcript_words_filler ON transcript_words(transcript_id, is_filler);