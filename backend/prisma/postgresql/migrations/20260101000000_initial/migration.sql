CREATE TABLE worker_definitions (
  id TEXT PRIMARY KEY,
  spec TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE skills (
  name TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE skill_files (
  skill_name TEXT NOT NULL REFERENCES skills(name) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content BYTEA NOT NULL,
  mode INTEGER NOT NULL,
  PRIMARY KEY (skill_name, path)
);

CREATE TABLE triggers (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  thread_id TEXT,
  actor_id TEXT,
  payload_ref TEXT NOT NULL,
  preview TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (source, external_id)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  objective TEXT NOT NULL,
  definition TEXT NOT NULL,
  origin_trigger_id TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  branch TEXT,
  status TEXT NOT NULL,
  result TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE subscriptions (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  thread_id TEXT NOT NULL,
  PRIMARY KEY (task_id, thread_id)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL UNIQUE,
  events_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  status TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX one_active_run ON runs(session_id) WHERE status IN ('pending', 'submitted');

CREATE TABLE inbox (
  id TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  trigger_id TEXT NOT NULL REFERENCES triggers(id),
  steer INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  run_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (target, trigger_id)
);

CREATE TABLE tool_actions (
  session_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, tool_call_id)
);

CREATE TABLE operations (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  cmd TEXT NOT NULL,
  status TEXT NOT NULL,
  pgid INTEGER,
  proc_start_time TEXT,
  deadline_at TEXT,
  log_path TEXT,
  exit_code INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX one_command_per_task ON operations(task_id) WHERE status IN ('pending', 'running', 'unknown');

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL,
  target TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL,
  external_message_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
