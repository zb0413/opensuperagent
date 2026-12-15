import { currentClient } from "../client.js";

const RECORD_ID = "default";

export interface StoredSettings {
  adapters?: unknown;
  revision?: number;
}

/** Persists settings overrides in the existing settings table. */
export class SettingsRepo {
  async load(): Promise<StoredSettings | null> {
    const row = await currentClient().settings.findUnique({
      where: { id: RECORD_ID },
    });
    if (!row?.data) return null;
    try {
      const parsed = JSON.parse(row.data) as StoredSettings;
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  async save(data: StoredSettings): Promise<void> {
    await currentClient().settings.upsert({
      where: { id: RECORD_ID },
      create: {
        id: RECORD_ID,
        data: JSON.stringify(data),
        updatedAt: new Date().toISOString(),
      },
      update: {
        data: JSON.stringify(data),
        updatedAt: new Date().toISOString(),
      },
    });
  }
}
