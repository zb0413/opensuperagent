-- CreateTable
CREATE TABLE "task_timing_analyses" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "task_id" TEXT NOT NULL,
    "trace_id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "stats" TEXT NOT NULL,
    "analysis" TEXT NOT NULL,
    "created_at" TEXT NOT NULL
);

-- CreateIndex
CREATE INDEX "task_timing_analyses_task_created"
  ON "task_timing_analyses"("task_id", "created_at" DESC);
