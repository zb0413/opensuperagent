import { currentClient } from "../client.js";

export class ChannelRouteRepo {
  async upsert(channel: string, threadId: string, target: string): Promise<void> {
    await currentClient().channelRoute.upsert({
      where: { channel_threadId: { channel, threadId } },
      create: { channel, threadId, target, updatedAt: new Date().toISOString() },
      update: { target, updatedAt: new Date().toISOString() },
    });
  }

  async get(channel: string, threadId: string): Promise<string | null> {
    const r = await currentClient().channelRoute.findUnique({
      where: { channel_threadId: { channel, threadId } },
    });
    return r?.target ?? null;
  }
}
