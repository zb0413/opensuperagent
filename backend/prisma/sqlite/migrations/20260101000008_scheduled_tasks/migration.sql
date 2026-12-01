CREATE TABLE scheduled_tasks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0,
  rule TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE schedule_occurrences (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  task_id TEXT,
  trigger_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (schedule_id) REFERENCES scheduled_tasks(id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX schedule_occurrences_schedule_scheduled_key
  ON schedule_occurrences(schedule_id, scheduled_at);
CREATE INDEX schedule_occurrences_scheduled_status
  ON schedule_occurrences(scheduled_at, status);
CREATE INDEX scheduled_tasks_enabled_archived
  ON scheduled_tasks(enabled, archived);
