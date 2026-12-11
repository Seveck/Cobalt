CREATE TABLE IF NOT EXISTS claims (
    id         TEXT PRIMARY KEY NOT NULL,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    scope      TEXT NOT NULL,
    holder     TEXT NOT NULL,
    note       TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    token      TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_claims_project ON claims(project_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_claims_expires ON claims(expires_at);

CREATE TABLE IF NOT EXISTS board_entries (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('decision', 'blocker', 'next', 'done', 'note')),
    author     TEXT NOT NULL,
    text       TEXT NOT NULL CHECK (length(text) <= 600),
    task       TEXT,
    refs       TEXT NOT NULL CHECK (json_valid(refs) AND json_type(refs) = 'array'),
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_board_entries_project ON board_entries(project_id, seq);
CREATE INDEX IF NOT EXISTS idx_board_entries_created ON board_entries(created_at);
