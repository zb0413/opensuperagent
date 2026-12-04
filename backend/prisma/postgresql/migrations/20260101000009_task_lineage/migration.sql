ALTER TABLE tasks ADD COLUMN source_task_id TEXT;
ALTER TABLE tasks ADD COLUMN parent_task_id TEXT;
ALTER TABLE tasks ADD COLUMN trace_id TEXT;
ALTER TABLE tasks ADD COLUMN handoff_trigger_id TEXT;

CREATE INDEX tasks_trace_id ON tasks(trace_id);
CREATE INDEX tasks_parent_task_id ON tasks(parent_task_id);
