-- ============================================================================
-- F6: proveedores de IA OpenAI-compatible y sugerencias aprobables.
-- ============================================================================

CREATE TABLE ai_providers (
  id                          TEXT PRIMARY KEY,
  name                        TEXT NOT NULL,
  type                        TEXT NOT NULL CHECK (type IN
                                ('openrouter', 'opencode', 'ollama', 'llamacpp', 'custom')),
  base_url                    TEXT NOT NULL,
  api_key_enc                 TEXT,
  api_key_mask                TEXT,
  default_model               TEXT,
  context_tokens              INTEGER NOT NULL DEFAULT 8192 CHECK (context_tokens >= 512),
  timeout_ms                  INTEGER NOT NULL DEFAULT 120000
                                CHECK (timeout_ms BETWEEN 10000 AND 600000),
  enabled                     INTEGER NOT NULL DEFAULT 1,
  allow_internet_transcripts  INTEGER NOT NULL DEFAULT 0,
  created_at                  INTEGER NOT NULL,
  updated_at                  INTEGER NOT NULL
);

CREATE TABLE ai_suggestions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider_id   TEXT REFERENCES ai_providers(id) ON DELETE SET NULL,
  provider_name TEXT,
  provider_type TEXT,
  model         TEXT,
  type          TEXT NOT NULL CHECK (type IN
                  ('cuts', 'hook', 'clips', 'translation', 'overlays')),
  status        TEXT NOT NULL CHECK (status IN ('proposed', 'applied', 'rejected')),
  payload_json  TEXT NOT NULL,
  meta_json     TEXT,
  instructions  TEXT,
  created_at    INTEGER NOT NULL,
  applied_at    INTEGER
);

CREATE INDEX ai_suggestions_project ON ai_suggestions(project_id, created_at DESC);
