CREATE INDEX IF NOT EXISTS idx_telemetry_time_id ON telemetry_logs(timestamp, id);
CREATE INDEX IF NOT EXISTS idx_telemetry_client_time_id
    ON telemetry_logs(client_name, timestamp, id);
CREATE INDEX IF NOT EXISTS idx_telemetry_project_time_id
    ON telemetry_logs(project_id, timestamp, id);
DROP INDEX IF EXISTS idx_telemetry_time;
DROP INDEX IF EXISTS idx_telemetry_client;
DROP INDEX IF EXISTS idx_telemetry_project;

CREATE INDEX IF NOT EXISTS idx_proposals_time_id ON memory_proposals(created_at, id);
CREATE INDEX IF NOT EXISTS idx_proposals_status_time_id
    ON memory_proposals(status, created_at, id);

CREATE INDEX IF NOT EXISTS idx_memories_top_nodes
    ON memories(hit_count + reuse_count DESC, hit_count DESC, id)
    WHERE is_encrypted = 0 AND (hit_count > 0 OR reuse_count > 0);
