import { currentClient } from "../client.js";

export const SETTINGS_ROW_ID = "runtime";

export interface SettingsRecord {
  id: string;
  data: string;
  updatedAt: string;
}

export class SettingsRepo {
  async get(): Promise<SettingsRecord | null> {
    return currentClient().settings.findUnique({
      where: { id: SETTINGS_ROW_ID },
    });
  }

  async upsert(data: unknown, updatedAt: string): Promise<void> {
    const serialized = JSON.stringify(data);
    await currentClient().settings.upsert({
      where: { id: SETTINGS_ROW_ID },
      create: { id: SETTINGS_ROW_ID, data: serialized, updatedAt },
      update: { data: serialized, updatedAt },
    });
  }
}
