-- Latest invalidation per branch and node, including hard-deleted nodes. This is
-- derived state. A tombstone deliberately has no foreign key to the memory.
CREATE TABLE IF NOT EXISTS graph_changes (
    branch_id TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    changed_us INTEGER NOT NULL,
    PRIMARY KEY (branch_id, memory_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_graph_changes_cursor ON graph_changes(changed_us);
CREATE INDEX IF NOT EXISTS idx_graph_changes_branch_cursor ON graph_changes(branch_id, changed_us);
CREATE INDEX IF NOT EXISTS idx_memories_graph_order
    ON memories(branch_id, is_core_pin DESC, relevance_score DESC, id);

-- The view centralizes cursor allocation. SQLite serializes writers, so the
-- cursor remains increasing even within one millisecond or after clock rollback.
CREATE VIEW IF NOT EXISTS record_graph_change AS
    SELECT branch_id, memory_id FROM graph_changes WHERE 0;
CREATE TRIGGER IF NOT EXISTS record_graph_change_insert
INSTEAD OF INSERT ON record_graph_change
BEGIN
    INSERT INTO graph_changes (branch_id, memory_id, changed_us)
    VALUES (NEW.branch_id, NEW.memory_id,
            max(CAST(round(unixepoch('subsec') * 1000) AS INTEGER) * 1000,
                coalesce((SELECT max(changed_us) + 1 FROM graph_changes), 0)))
    ON CONFLICT (branch_id, memory_id) DO UPDATE SET changed_us = excluded.changed_us;
END;

CREATE TRIGGER IF NOT EXISTS graph_memory_insert AFTER INSERT ON memories BEGIN
    INSERT INTO record_graph_change VALUES (NEW.branch_id, NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS graph_memory_delete AFTER DELETE ON memories BEGIN
    INSERT INTO record_graph_change VALUES (OLD.branch_id, OLD.id);
END;
CREATE TRIGGER IF NOT EXISTS graph_memory_update AFTER UPDATE ON memories
WHEN OLD.branch_id IS NOT NEW.branch_id OR OLD.project_id IS NOT NEW.project_id
  OR OLD.source_doc_id IS NOT NEW.source_doc_id OR OLD.source_type IS NOT NEW.source_type
  OR OLD.category IS NOT NEW.category OR OLD.status IS NOT NEW.status
  OR OLD.confidence IS NOT NEW.confidence OR OLD.is_core_pin IS NOT NEW.is_core_pin
  OR OLD.is_reusable IS NOT NEW.is_reusable OR OLD.is_encrypted IS NOT NEW.is_encrypted
  OR OLD.reuse_count IS NOT NEW.reuse_count OR OLD.hit_count IS NOT NEW.hit_count
  OR OLD.relevance_score IS NOT NEW.relevance_score OR OLD.chunk_tokens IS NOT NEW.chunk_tokens
  OR OLD.superseded_by IS NOT NEW.superseded_by OR OLD.pos_x IS NOT NEW.pos_x
  OR OLD.pos_y IS NOT NEW.pos_y OR OLD.pos_z IS NOT NEW.pos_z
  OR OLD.content IS NOT NEW.content OR OLD.updated_at IS NOT NEW.updated_at
BEGIN
    INSERT INTO record_graph_change
        SELECT OLD.branch_id, OLD.id WHERE OLD.branch_id IS NOT NEW.branch_id;
    INSERT INTO record_graph_change VALUES (NEW.branch_id, NEW.id);
END;
-- Refreshing the source's incident edges is enough for edge-only mutations.
CREATE TRIGGER IF NOT EXISTS graph_edge_insert AFTER INSERT ON memory_edges BEGIN
    INSERT INTO record_graph_change SELECT branch_id, id FROM memories WHERE id = NEW.source_id;
END;
CREATE TRIGGER IF NOT EXISTS graph_edge_delete AFTER DELETE ON memory_edges BEGIN
    INSERT INTO record_graph_change SELECT branch_id, id FROM memories WHERE id = OLD.source_id;
END;
CREATE TRIGGER IF NOT EXISTS graph_edge_update AFTER UPDATE ON memory_edges BEGIN
    INSERT INTO record_graph_change
        SELECT branch_id, id FROM memories WHERE id IN (OLD.source_id, NEW.source_id);
END;

-- Seed once for databases created before graph cursors were available.
INSERT OR IGNORE INTO graph_changes (branch_id, memory_id, changed_us)
SELECT branch_id, id, coalesce(CAST(round(unixepoch(updated_at, 'subsec') * 1000) AS INTEGER) * 1000, 0)
FROM memories WHERE NOT EXISTS (SELECT 1 FROM graph_changes);
