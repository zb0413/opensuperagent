import { useMemo, useState } from "react";
import {
  ArrowUpRightIcon,
  RobotIcon,
  ShieldCheckIcon,
  SquaresFourIcon,
  StackIcon,
} from "@phosphor-icons/react";
import { t as tr, useLocale } from "../i18n";
import type { Overview, WorkerDefinition } from "../api";
import { EmptyState, PageHeading, SectionTitle } from "../components/shared";

const ALL = "all";
const UNASSIGNED = "unassigned";

export function WorkersPage({
  data,
  teamId,
  onWorker,
}: {
  data: Overview;
  teamId?: string | null;
  onWorker: (id: string) => void;
}) {
  useLocale();
  const teams = useMemo(() => data.teams ?? [], [data.teams]);
  const [selected, setSelected] = useState(() =>
    teamId && teams.some((team) => team.id === teamId) ? teamId : ALL,
  );
  const selectedTeam = teams.find((team) => team.id === selected);
  const scope = selectedTeam
    ? selectedTeam.id
    : selected === UNASSIGNED
      ? UNASSIGNED
      : ALL;

  const { visible, unassignedIds, assignedCount } = useMemo(() => {
    const byId = new Map(data.definitions.map((definition) => [definition.id, definition]));
    const assigned = new Set<string>();
    for (const team of teams) {
      for (const id of team.workers) assigned.add(id);
    }
    const unassigned = data.definitions
      .filter((definition) => !assigned.has(definition.id))
      .map((definition) => definition.id);
    let list: WorkerDefinition[];
    if (scope === ALL) list = data.definitions;
    else if (scope === UNASSIGNED)
      list = data.definitions.filter((definition) => unassigned.includes(definition.id));
    else
      list = (selectedTeam?.workers ?? [])
        .map((id) => byId.get(id))
        .filter((definition): definition is WorkerDefinition => !!definition);
    return { visible: list, unassignedIds: unassigned, assignedCount: assigned.size };
  }, [data.definitions, scope, selectedTeam, teams]);

  const scopeTitle =
    scope === ALL
      ? tr("workers.all")
      : scope === UNASSIGNED
        ? tr("workers.unassigned")
        : (selectedTeam?.id ?? tr("workers.all"));
  const scopeDescription =
    scope === ALL
      ? tr("workers.allHint")
      : scope === UNASSIGNED
        ? tr("workers.unassignedHint")
        : tr(selectedTeam?.description ?? "");

  return (
    <>
      <PageHeading
        eyebrow="WORKERS"
        title={tr("workers.title")}
        description={tr("workers.description")}
        action={
          <span className="subtle-tag">
            <RobotIcon size={15} />
            {data.definitions.length} {tr("workers.countDefinitions")}{" "}
          </span>
        }
      />
      <div className="workers-layout">
        <aside className="team-rail">
          <SectionTitle
            title={tr("workers.teams")}
            meta={tr("workers.teamsMeta", { v0: teams.length })}
          />
          <div className="team-list">
            <button
              className={`team-item ${scope === ALL ? "active" : ""}`}
              aria-pressed={scope === ALL}
              onClick={() => setSelected(ALL)}
            >
              <span className="team-icon">
                <SquaresFourIcon size={17} />
              </span>
              <span className="team-item-copy">
                <strong>{tr("workers.all")}</strong>
                <small>{tr("workers.allHint")}</small>
              </span>
              <span className="team-item-count">{data.definitions.length}</span>
            </button>
            {teams.map((team) => {
              const count = team.workers.filter((id) =>
                data.definitions.some((definition) => definition.id === id),
              ).length;
              return (
                <button
                  key={team.id}
                  className={`team-item ${scope === team.id ? "active" : ""}`}
                  aria-pressed={scope === team.id}
                  onClick={() => setSelected(team.id)}
                >
                  <span className="team-icon">
                    <RobotIcon size={17} />
                  </span>
                  <span className="team-item-copy">
                    <strong>{team.id}</strong>
                    <small>{tr(team.description)}</small>
                    <em>
                      <ShieldCheckIcon size={11} />
                      {tr("workers.triage")}: {team.triage}
                    </em>
                  </span>
                  <span className="team-item-count">{count}</span>
                </button>
              );
            })}
            <button
              className={`team-item ${scope === UNASSIGNED ? "active" : ""}`}
              aria-pressed={scope === UNASSIGNED}
              onClick={() => setSelected(UNASSIGNED)}
            >
              <span className="team-icon">
                <StackIcon size={17} />
              </span>
              <span className="team-item-copy">
                <strong>{tr("workers.unassigned")}</strong>
                <small>{tr("workers.unassignedHint")}</small>
              </span>
              <span className="team-item-count">{unassignedIds.length}</span>
            </button>
          </div>
          <p className="team-rail-footnote">
            {tr("workers.assignedHint", { v0: assignedCount })}{" "}
          </p>
        </aside>
        <section className="workers-content">
          <SectionTitle
            title={scopeTitle}
            meta={tr("workers.scopeCount", { v0: visible.length })}
            action={
              scopeDescription ? (
                <span className="subtle-tag">{scopeDescription} </span>
              ) : undefined
            }
          />
          <div className="catalog-grid">
            {visible.map((definition) => {
              const tasks = data.tasks.filter(
                (task) => task.definition.id === definition.id,
              );
              return (
                <button
                  className="worker-card"
                  key={definition.id}
                  onClick={() => onWorker(definition.id)}
                >
                  <div className="worker-card-top">
                    <span className="object-icon teal">
                      <RobotIcon size={26} />
                    </span>
                    <ArrowUpRightIcon size={19} />
                  </div>
                  <h2>{definition.id}</h2>
                  <p>{tr(definition.description)}</p>
                  <div className="worker-spec">
                    <div>
                      <span>{tr("common.provider")}</span>
                      <b>
                        {definition.resolvedProvider ??
                          definition.provider ??
                          tr("common.default")}
                      </b>
                    </div>
                    <div>
                      <span>{tr("common.model")}</span>
                      <b>{definition.resolvedModel ?? definition.model}</b>
                    </div>
                    <div>
                      <span>{tr("common.agentType")}</span>
                      <b>{definition.agent_type ?? tr("common.default")}</b>
                    </div>
                  </div>
                  <div className="worker-capabilities">
                    <span>
                      {definition.tools.length} {tr("workers.countTools")}
                    </span>
                    <span>
                      {definition.skills.length} {tr("workers.countSkillRefs")}
                    </span>
                  </div>
                  <div className="worker-skills">
                    {definition.skills.map((skill) => (
                      <span key={skill}>{skill}</span>
                    ))}
                  </div>
                  <div className="worker-card-footer">
                    <span>
                      <i className="state-dot running" />
                      {tr("common.enabled")}{" "}
                    </span>
                    <span>
                      {
                        tasks.filter((task) =>
                          ["active", "waiting", "pending"].includes(task.status),
                        ).length
                      }{" "}
                      {tr("workers.tasksActive")} {tasks.length}{" "}
                      {tr("common.count.tasks")}{" "}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
          {!data.definitions.length && (
            <EmptyState title={tr("workers.empty")}>
              {tr("workers.emptyHint")}{" "}
            </EmptyState>
          )}
          {data.definitions.length > 0 && visible.length === 0 && (
            <EmptyState title={tr("workers.filteredEmpty")}>
              {tr("workers.filteredEmptyHint")}{" "}
            </EmptyState>
          )}
        </section>
      </div>
      <div className="architecture-note">
        <ShieldCheckIcon size={22} />
        <div>
          <h3>{tr("workers.noteTitle")}</h3>
          <p>{tr("workers.noteBody")} </p>
        </div>
      </div>
    </>
  );
}
