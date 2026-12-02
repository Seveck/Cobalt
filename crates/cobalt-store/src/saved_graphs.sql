CREATE TABLE IF NOT EXISTS saved_graphs (
    id TEXT PRIMARY KEY,
    spec_json TEXT NOT NULL CHECK (json_valid(spec_json)),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memories_graph_activity
    ON memories(branch_id, max(created_at, updated_at) DESC, id)
    WHERE is_encrypted = 0 AND status IN ('active', 'archived');
CREATE INDEX IF NOT EXISTS idx_memories_graph_created
    ON memories(branch_id, created_at)
    WHERE is_encrypted = 0 AND status IN ('active', 'archived');
CREATE INDEX IF NOT EXISTS idx_memories_graph_updated
    ON memories(branch_id, updated_at)
    WHERE is_encrypted = 0 AND status IN ('active', 'archived');
