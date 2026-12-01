CREATE TABLE channel_routes (
  channel TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  target TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (channel, thread_id)
);
