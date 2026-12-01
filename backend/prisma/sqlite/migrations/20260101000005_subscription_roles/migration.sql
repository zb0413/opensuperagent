ALTER TABLE subscriptions ADD COLUMN role TEXT NOT NULL DEFAULT 'observer';
ALTER TABLE subscriptions ADD COLUMN cursor_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbox ADD COLUMN mode TEXT NOT NULL DEFAULT 'execute';

CREATE INDEX subscriptions_thread_role ON subscriptions(thread_id, role);
