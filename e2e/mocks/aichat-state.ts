import type {
  InboundMessage,
  Overview,
  Run,
  Task,
  TaskFlow,
  WorkerDefinition,
} from "../../frontend/src/api";

const worker: WorkerDefinition = {
  id: "backend",
  description: "Backend engineer",
  systemPrompt: "",
  model: "test-model",
  tools: [],
  skills: [],
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function now(): string {
  return new Date().toISOString();
}

function makeTask(input: {
  id: string;
  objective: string;
  triggerId: string;
  createdAt?: string;
}): Task {
  const at = input.createdAt ?? now();
  return {
    id: input.id,
    objective: input.objective,
    definition: worker,
    originTriggerId: input.triggerId,
    workspacePath: `/workspace/${input.id}`,
    branch: null,
    status: "active",
    result: null,
    createdAt: at,
    updatedAt: at,
    source: "console",
    runCount: 0,
  };
}

function makeFlow(task: Task, text: string): TaskFlow {
  const origin: InboundMessage = {
    id: `message-${task.originTriggerId}`,
    source: "console",
    preview: text,
    status: "received",
    threadId: null,
    actorId: "user",
    externalId: task.originTriggerId,
    createdAt: task.createdAt,
    routes: [],
  };
  return {
    task,
    origin,
    runs: [],
    routerRuns: [],
    journal: [],
    subscriptions: [],
    operations: [],
    deliveries: [],
  };
}

export class ChatState {
  private readonly baseOverview: Overview;
  private tasks: Task[];
  private flows = new Map<string, TaskFlow>();
  private taskSeq = 1;
  private triggerSeq = 2;

  constructor(baseOverview: Overview, baseFlow: TaskFlow) {
    this.baseOverview = clone(baseOverview);
    this.tasks = clone(baseOverview.tasks);
    for (const task of this.tasks) {
      const flow = clone(baseFlow);
      flow.task = task;
      this.flows.set(task.id, flow);
    }
  }

  listTasks(): Task[] {
    return clone(this.tasks);
  }

  findTask(id: string): Task | undefined {
    return this.tasks.find((task) => task.id === id);
  }

  flow(id: string): TaskFlow | null {
    const flow = this.flows.get(id);
    if (!flow) return null;
    const task = this.findTask(id);
    return clone({ ...flow, task: task ?? flow.task });
  }

  queueGoal(_text: string): {
    trigger: { id: string };
    decision: { kind: "router" };
  } {
    const triggerId = `trigger-e2e-${String(this.triggerSeq++).padStart(4, "0")}`;
    return { trigger: { id: triggerId }, decision: { kind: "router" } };
  }

  createTask(text: string): { trigger: { id: string }; taskId: string } {
    const triggerId = `trigger-e2e-${String(this.triggerSeq++).padStart(4, "0")}`;
    const task = makeTask({
      id: `task-e2e-${String(++this.taskSeq).padStart(4, "0")}`,
      objective: text,
      triggerId,
    });
    this.tasks.push(task);
    this.flows.set(task.id, makeFlow(task, text));
    return { trigger: { id: triggerId }, taskId: task.id };
  }

  registerScheduledTask(input: { triggerId: string; objective: string }): Task {
    const task = makeTask({
      id: `task-scheduled-${String(++this.taskSeq).padStart(4, "0")}`,
      objective: input.objective,
      triggerId: input.triggerId,
    });
    this.tasks.push(task);
    this.flows.set(task.id, makeFlow(task, input.objective));
    return task;
  }

  completeTask(id: string, summary: string): void {
    const task = this.findTask(id);
    if (!task) return;
    task.status = "completed";
    task.updatedAt = now();
    task.result = { outcome: "success", notice: "", summary };
  }

  appendMessage(id: string, text: string): void {
    const task = this.findTask(id);
    const flow = this.flows.get(id);
    if (!task || !flow) return;
    const at = now();
    const run: Run = {
      id: `run-e2e-${id}-${flow.runs.length + 1}`,
      status: "active",
      createdAt: at,
      updatedAt: at,
      inputs: [
        {
          id: `input-e2e-${flow.runs.length + 1}`,
          source: "console",
          preview: text,
          steer: 0,
          createdAt: at,
        },
      ],
      actions: [],
    };
    flow.runs.push(run);
    task.updatedAt = at;
    task.runCount += 1;
  }

  overview(): Overview {
    return clone({ ...this.baseOverview, tasks: this.tasks });
  }
}
