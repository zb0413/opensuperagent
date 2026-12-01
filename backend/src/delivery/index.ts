import type { Store } from "../storage/index.js";
import type { Delivery } from "../types.js";
import { HttpError } from "../channels/http.js";

export interface DeliveryChannel {
  readonly name: string;
  isEnabled?(): boolean;
  send(delivery: Delivery): Promise<{ externalMessageId: string | null }>;
}

export class ConsoleChannel implements DeliveryChannel {
  readonly name = "console";
  async send(delivery: Delivery) {
    return { externalMessageId: `console:${delivery.id}` };
  }
}

export class DeliveryService {
  private readonly channels = new Map<string, DeliveryChannel>();
  private flushing: Promise<number> | null = null;
  constructor(
    private readonly store: Store,
    private readonly onStatus?: (delivery: Delivery, error?: string) => void,
  ) {
    this.register(new ConsoleChannel());
  }
  register(channel: DeliveryChannel) {
    this.channels.set(channel.name, channel);
  }
  async recoverInterrupted(): Promise<number> {
    return this.store.deliveries.recoverInterrupted();
  }
  async enqueue(input: {
    channel: string;
    target: string;
    content: string;
    idempotencyKey: string;
  }): Promise<Delivery> {
    return this.store.deliveries.insert(input);
  }
  flushPending(): Promise<number> {
    if (this.flushing) return this.flushing;
    this.flushing = this.flush().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }
  private async flush(): Promise<number> {
    const groups = new Map<string, Delivery[]>();
    const blocked = await this.store.deliveries.listBlockedTargets();
    for (const delivery of await this.store.deliveries.listPending()) {
      if (blocked.has(`${delivery.channel}:${delivery.target}`)) continue;
      const key = `${delivery.channel}:${delivery.target}`;
      const group = groups.get(key);
      if (group) group.push(delivery);
      else groups.set(key, [delivery]);
    }
    let sent = 0;
    const queues = [...groups.values()];
    // Claim the first delivery of every destination up front (one parallel
    // batch) so unrelated destinations start their network I/O concurrently.
    // Further items are claimed only after the previous one completes,
    // preserving per-destination ordering and the "stop after uncertain" rule.
    const firstClaims = await Promise.all(
      queues.map((queue) =>
        this.store.deliveries.markStatus(queue[0]!.id, "pending", "sending"),
      ),
    );
    await Promise.all(
      Array.from({ length: Math.min(8, queues.length) }, async (_, worker) => {
        // Rotate worker index so each worker starts on a different destination.
        let q = worker % queues.length;
        while (q < queues.length) {
          const queue = queues[q]!;
          q += Math.min(8, queues.length);
          let claimed = firstClaims[queues.indexOf(queue)]!;
          let index = 0;
          while (claimed) {
            const delivery = queue[index]!;
            index++;
            const channel = this.channels.get(delivery.channel);
            if (channel?.isEnabled && !channel.isEnabled()) break;
            try {
              if (!channel)
                throw new HttpError(400, "No registered delivery channel");
              const result = await channel.send(delivery);
              await this.store.deliveries.markSent(delivery.id, result.externalMessageId);
              sent++;
              this.onStatus?.((await this.store.deliveries.get(delivery.id))!);
            } catch (error) {
              const status =
                error instanceof HttpError && error.status < 500
                  ? "failed"
                  : "unknown";
              await this.store.deliveries.markStatus(delivery.id, "sending", status);
              this.onStatus?.(
                (await this.store.deliveries.get(delivery.id))!,
                String(error),
              );
              if (status === "unknown") break;
            }
            if (index < queue.length)
              claimed = await this.store.deliveries.markStatus(
                queue[index]!.id,
                "pending",
                "sending",
              );
            else break;
          }
        }
      }),
    );
    return sent;
  }
}
