import type { Ingress } from "../ingress/index.js";
import type { IngressResult } from "../ingress/index.js";
import { newId } from "../ids.js";

/** Turn a fired schedule into a console-sourced Trigger routed through the Router. */
export class ScheduledChannelIngress {
  constructor(private readonly ingress: Ingress) {}

  async submit(input: {
    scheduleId: string;
    scheduledAt: string;
    text: string;
  }): Promise<IngressResult> {
    const id = newId("msg");
    return await this.ingress.accept({
      source: "console",
      externalId: `schedule:${input.scheduleId}:${input.scheduledAt}:${id}`,
      threadId: `schedule:${id}`,
      actorId: "schedule",
      preview: input.text.slice(0, 200),
      payload: {
        text: input.text,
        scheduleId: input.scheduleId,
        scheduledAt: input.scheduledAt,
      },
    });
  }
}
