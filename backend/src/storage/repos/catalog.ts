import { currentClient } from "../client.js";
import type { SkillFile, SkillMeta, WorkerDefinitionSpec } from "../../types.js";
import { validateWorkerTools } from "../../worker/definition.js";
import { nowIso } from "../../ids.js";

export class CatalogRepo {
  async upsertDefinition(spec: WorkerDefinitionSpec, active = true): Promise<void> {
    validateWorkerTools(spec);
    await currentClient().workerDefinition.upsert({
      where: { id: spec.id },
      create: {
        id: spec.id,
        spec: JSON.stringify(spec),
        active: active ? 1 : 0,
        updatedAt: nowIso(),
      },
      update: {
        spec: JSON.stringify(spec),
        active: active ? 1 : 0,
        updatedAt: nowIso(),
      },
    });
  }

  async getDefinition(id: string): Promise<WorkerDefinitionSpec | null> {
    const r = await currentClient().workerDefinition.findUnique({ where: { id } });
    return r ? (JSON.parse(r.spec) as WorkerDefinitionSpec) : null;
  }

  async listActiveDefinitions(): Promise<WorkerDefinitionSpec[]> {
    const rows = await currentClient().workerDefinition.findMany({
      where: { active: 1 },
      orderBy: { id: "asc" },
    });
    return rows.map((r) => JSON.parse(r.spec) as WorkerDefinitionSpec);
  }

  async upsertSkill(name: string, description: string): Promise<void> {
    await currentClient().skill.upsert({
      where: { name },
      create: { name, description, updatedAt: nowIso() },
      update: { description, updatedAt: nowIso() },
    });
  }

  async replaceSkillFiles(
    skillName: string,
    files: Omit<SkillFile, "skillName">[],
  ): Promise<void> {
    await currentClient().skillFile.deleteMany({ where: { skillName } });
    if (files.length > 0) {
      await currentClient().skillFile.createMany({
        data: files.map((f) => ({
          skillName,
          path: f.path,
          content: new Uint8Array(f.content),
          mode: f.mode,
        })),
      });
    }
  }

  async listSkills(): Promise<SkillMeta[]> {
    const rows = await currentClient().skill.findMany({ orderBy: { name: "asc" } });
    return rows.map((r) => ({
      name: r.name,
      description: r.description,
      updatedAt: r.updatedAt,
    }));
  }

  async getSkillFiles(skillName: string): Promise<SkillFile[]> {
    const rows = await currentClient().skillFile.findMany({
      where: { skillName },
    });
    return rows.map((r) => ({
      skillName: r.skillName,
      path: r.path,
      content: Buffer.from(r.content),
      mode: r.mode,
    }));
  }
}
