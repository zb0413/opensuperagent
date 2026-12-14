ALTER TABLE "agent_memories"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'fact';

CREATE INDEX "agent_memories_workspace_kind"
  ON "agent_memories"("workspace_key", "kind", "updated_at" DESC);
