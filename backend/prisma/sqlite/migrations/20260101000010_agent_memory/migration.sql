CREATE TABLE agent_memories (
  id TEXT PRIMARY KEY,
  workspace_key TEXT NOT NULL,
  memory_key TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL,
  session_id TEXT,
  run_id TEXT,
  importance INTEGER NOT NULL DEFAULT 5,
  use_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX agent_memories_workspace_key
  ON agent_memories(workspace_key, memory_key);
CREATE INDEX agent_memories_workspace_updated
  ON agent_memories(workspace_key, updated_at);
CREATE INDEX agent_memories_workspace_rank
  ON agent_memories(workspace_key, importance, updated_at);
