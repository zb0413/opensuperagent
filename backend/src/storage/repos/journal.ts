import { currentClient, type PrismaLikeClient } from "../client.js";
import { newId } from "../../ids.js";

export interface JournalEvent {
  id: string;
  scope: string;
  kind: string;
  summary: string;
  payload: string;
  createdAt: string;
}

export class JournalRepo {
  constructor(private readonly client?: PrismaLikeClient) {}

  private db(): PrismaLikeClient {
    return this.client ?? currentClient();
  }

  async emit(input: {
    scope: string;
    kind: string;
    summary: string;
    payload?: unknown;
  }): Promise<JournalEvent> {
    const event: JournalEvent = {
      id: newId("evt"),
      scope: input.scope,
      kind: input.kind,
      summary: input.summary,
      payload: JSON.stringify(input.payload ?? {}),
      createdAt: new Date().toISOString(),
    };
    await this.db().journal.create({ data: event });
    return event;
  }

  async latestAt(scope: string, kind: string): Promise<string | null> {
    const r = await this.db().journal.findFirst({
      where: { scope, kind },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    return r?.createdAt ?? null;
  }

  async list(filter?: {
    scope?: string;
    kind?: string;
    since?: string;
    limit?: number;
  }): Promise<JournalEvent[]> {
    const rows = await this.db().journal.findMany({
      where: {
        ...(filter?.scope ? { scope: filter.scope } : {}),
        ...(filter?.kind ? { kind: filter.kind } : {}),
        ...(filter?.since ? { createdAt: { gt: filter.since } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: filter?.limit ?? 100,
    });
    return rows;
  }
}
