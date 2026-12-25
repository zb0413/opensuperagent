import type { AppConfig } from "../config.js";
import type { PrismaLikeClient } from "./client.js";
import { createClient, isInTransaction, runWithClient, setRootClient } from "./client.js";
import { migrate } from "./migrate.js";
import { TriggerRepo } from "./repos/triggers.js";
import { InboxRepo } from "./repos/inbox.js";
import { TaskRepo } from "./repos/tasks.js";
import { SessionRepo, RunRepo } from "./repos/sessions.js";
import { OperationRepo } from "./repos/operations.js";
import { DeliveryRepo } from "./repos/deliveries.js";
import { CatalogRepo } from "./repos/catalog.js";
import { ToolActionRepo } from "./repos/tool-actions.js";
import { ThreadRepo } from "./repos/threads.js";
import { AgentReceiptRepo } from "./repos/agent-receipts.js";
import { ChannelRouteRepo } from "./repos/channel-routes.js";
import { JournalRepo } from "./repos/journal.js";
import { ScheduleRepo, ScheduleOccurrenceRepo } from "./repos/schedules.js";
import { AgentMemoryRepo } from "./repos/agent-memories.js";
import { TaskTimingAnalysisRepo } from "./repos/task-timing-analyses.js";
import { TaskCostAnalysisRepo } from "./repos/task-cost-analyses.js";
import { SettingsRepo } from "./repos/settings.js";

export { migrate, type PrismaLikeClient };

export class Store {
  readonly triggers: TriggerRepo;
  readonly inbox: InboxRepo;
  readonly tasks: TaskRepo;
  readonly sessions: SessionRepo;
  readonly runs: RunRepo;
  readonly operations: OperationRepo;
  readonly deliveries: DeliveryRepo;
  readonly catalog: CatalogRepo;
  readonly toolActions: ToolActionRepo;
  readonly threads: ThreadRepo;
  readonly agentReceipts: AgentReceiptRepo;
  readonly channelRoutes: ChannelRouteRepo;
  readonly journal: JournalRepo;
  readonly schedules: ScheduleRepo;
  readonly scheduleOccurrences: ScheduleOccurrenceRepo;
  readonly agentMemories: AgentMemoryRepo;
  readonly taskTimingAnalyses: TaskTimingAnalysisRepo;
  readonly taskCostAnalyses: TaskCostAnalysisRepo;
  readonly settings: SettingsRepo;

  constructor(readonly db: PrismaLikeClient) {
    this.triggers = new TriggerRepo();
    this.inbox = new InboxRepo();
    this.threads = new ThreadRepo();
    this.tasks = new TaskRepo(this.threads);
    this.sessions = new SessionRepo();
    this.runs = new RunRepo();
    this.operations = new OperationRepo();
    this.deliveries = new DeliveryRepo();
    this.catalog = new CatalogRepo();
    this.toolActions = new ToolActionRepo();
    this.agentReceipts = new AgentReceiptRepo();
    this.channelRoutes = new ChannelRouteRepo();
    this.journal = new JournalRepo(db);
    this.schedules = new ScheduleRepo();
    this.scheduleOccurrences = new ScheduleOccurrenceRepo();
    this.agentMemories = new AgentMemoryRepo();
    this.taskTimingAnalyses = new TaskTimingAnalysisRepo();
    this.taskCostAnalyses = new TaskCostAnalysisRepo();
    this.settings = new SettingsRepo();
  }

  static async open(config: AppConfig): Promise<Store> {
    migrate(config.database, config.instance.data_root);
    const db = await createClient(config.database, config.instance.data_root);
    setRootClient(db);
    return new Store(db);
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (isInTransaction()) return fn();
    return this.db.$transaction(
      async (tx) => runWithClient(tx as unknown as PrismaLikeClient, fn),
      { maxWait: 30000, timeout: 60000 },
    );
  }

  async close(): Promise<void> {
    await this.db.$disconnect();
  }
}
