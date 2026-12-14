export type AgentMemoryKind = "fact" | "decision" | "pitfall";

export interface SaveDecisionInput {
  workspaceKey: string;
  topic?: string;
  decision: string;
  rationale?: string;
  key?: string;
  importance?: number;
  source?: string;
  sessionId?: string;
  runId?: string;
}

export interface SavePitfallInput {
  workspaceKey: string;
  error: string;
  resolution: string;
  toolName?: string;
  key?: string;
  importance?: number;
  source?: string;
  sessionId?: string;
  runId?: string;
}

export interface PitfallQuery {
  workspaceKey: string;
  error?: string;
  toolName?: string;
  limit?: number;
  maxChars?: number;
  trackUsage?: boolean;
}

export interface ErrorSignal {
  toolName: string;
  errorText: string;
  runId?: string;
}
