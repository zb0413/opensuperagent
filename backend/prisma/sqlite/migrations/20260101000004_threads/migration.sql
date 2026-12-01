CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  external_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  owner_task_id TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX threads_owner ON threads(owner_task_id);

CREATE TABLE thread_events (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  trigger_id TEXT REFERENCES triggers(id),
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_ref TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (thread_id, seq)
);

CREATE INDEX thread_events_thread_seq ON thread_events(thread_id, seq);
