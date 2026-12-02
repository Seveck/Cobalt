CREATE TABLE IF NOT EXISTS assistant_providers (
  id TEXT PRIMARY KEY NOT NULL,
  config TEXT NOT NULL CHECK (json_valid(config)),
  credential_id TEXT NULL,
  ciphertext BLOB NULL,
  nonce BLOB NULL,
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  CHECK ((ciphertext IS NULL) = (nonce IS NULL)),
  CHECK (credential_id IS NULL OR ciphertext IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_assistant_provider_active
  ON assistant_providers(is_active) WHERE is_active = 1;

CREATE TABLE IF NOT EXISTS assistant_conversations (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  project_id TEXT NULL REFERENCES projects(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_messages (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
  provider_id TEXT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('streaming', 'done', 'error', 'cancelled')),
  citations TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(citations)),
  sent_memory_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sent_memory_ids)),
  error TEXT NULL CHECK (error IS NULL OR json_valid(error)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_messages_conversation
  ON assistant_messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS assistant_gemini_history (
  message_id TEXT PRIMARY KEY NOT NULL REFERENCES assistant_messages(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  contents TEXT NOT NULL CHECK (json_valid(contents))
);

CREATE TABLE IF NOT EXISTS assistant_actions (
  id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT NOT NULL REFERENCES assistant_messages(id) ON DELETE CASCADE,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'rejected', 'undone')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  undo TEXT NULL CHECK (undo IS NULL OR json_valid(undo)),
  snapshot_id TEXT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_actions_message ON assistant_actions(message_id, id);

CREATE TABLE IF NOT EXISTS assistant_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  memory_ids TEXT NOT NULL CHECK (json_valid(memory_ids)),
  query TEXT NULL,
  project_id TEXT NULL REFERENCES projects(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
