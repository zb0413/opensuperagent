import { t as tr, useLocale } from "../i18n";
import { sourceName, sourceStatus } from "../lib/presentation";
import { memo, useEffect, useMemo, useState } from "react";
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  Position,
  MarkerType,
  type Node,
  type NodeProps,
  type Edge,
} from "@xyflow/react";
import {
  ActivityIcon,
  ArrowsSplitIcon,
  ArrowDownIcon,
  ArrowUpRightIcon,
  BrainIcon,
  ClockIcon,
  CpuIcon,
  GitBranchIcon,
  PlugsConnectedIcon,
  RobotIcon,
  ShieldCheckIcon,
  StackIcon,
} from "@phosphor-icons/react";
import type { Overview } from "../api";
import { SourceIcon } from "./shared";

type FlowData = {
  title: string;
  subtitle: string;
  type: string;
  meta?: string;
  active?: boolean;
  disabled?: boolean;
  tags?: string[];
  onOpen?: () => void;
};
type AgentNodeType = Node<FlowData, "agent">;
type DividerNodeType = Node<{ label: string }, "divider">;

function typeIcon(type: string, size: number) {
  switch (type) {
    case "connectors":
      return <PlugsConnectedIcon size={size} />;
    case "router":
      return <ArrowsSplitIcon size={size} />;
    case "teams":
      return <RobotIcon size={size} />;
    case "storage":
      return <StackIcon size={size} />;
    case "pump":
      return <CpuIcon size={size} />;
    case "memory":
      return <BrainIcon size={size} />;
    case "handoff":
      return <GitBranchIcon size={size} />;
    case "scheduler":
      return <ClockIcon size={size} />;
    case "supervisor":
      return <ShieldCheckIcon size={size} />;
    case "eventbus":
      return <ActivityIcon size={size} />;
    default:
      return <SourceIcon source={type} size={size} />;
  }
}

const AgentNode = memo(function AgentNode({ data }: NodeProps<AgentNodeType>) {
  useLocale();
  return (
    <div
      className={`flow-node node-${data.type} ${data.disabled ? "node-disabled" : ""}`}
    >
      <Handle type="target" position={Position.Left} id="in" />
      <Handle type="target" position={Position.Top} id="in-top" />
      <Handle type="target" position={Position.Bottom} id="in-bottom" />
      <button
        className="node-button"
        onClick={data.onOpen}
        aria-label={tr("common.view", { v0: data.title })}
      >
        <div className="node-top">
          <span className={`node-icon icon-${data.type}`}>
            {typeIcon(data.type, 21)}
          </span>
          <span className="node-title">
            <strong>{data.title}</strong>
            <small>{data.subtitle}</small>
          </span>
          {data.onOpen && <ArrowUpRightIcon size={15} className="node-open" />}
        </div>
        {data.tags && (
          <div className="node-tags">
            {data.tags.slice(0, 3).map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
            {!data.tags.length && <span>{tr("flow.noSkills")}</span>}
          </div>
        )}
        {data.meta && (
          <div className="node-bottom">
            <span className={`state-dot ${data.active ? "running" : ""}`} />
            {data.meta}
          </div>
        )}
      </button>
      <Handle type="source" position={Position.Right} id="out" />
      <Handle type="source" position={Position.Top} id="out-top" />
      <Handle type="source" position={Position.Bottom} id="out-bottom" />
    </div>
  );
});

const DividerNode = memo(function DividerNode({
  data,
}: NodeProps<DividerNodeType>) {
  return (
    <div className="flow-divider">
      <span>{data.label}</span>
    </div>
  );
});

const nodeTypes = { agent: AgentNode, divider: DividerNode };

export function FlowCanvas({
  data,
  onNavigate,
}: {
  data: Overview;
  onNavigate: (page: string) => void;
}) {
  const locale = useLocale();
  const [compact, setCompact] = useState(
    () => matchMedia("(max-width: 760px)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(max-width: 760px)");
    const update = () => setCompact(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const { nodes, edges, canvasHeight, teamStats } = useMemo(() => {
    const nodes: (AgentNodeType | DividerNodeType)[] = [];
    const edges: Edge[] = [];
    const node = (
      id: string,
      x: number,
      y: number,
      d: FlowData,
    ): AgentNodeType => ({
      id,
      type: "agent",
      position: { x, y },
      data: d,
    });
    const edge = (
      id: string,
      from: string,
      to: string,
      opts: Partial<Edge> = {},
    ) =>
      edges.push({
        id,
        source: from,
        target: to,
        sourceHandle: "out",
        targetHandle: "in",
        type: "smoothstep",
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 14,
          height: 14,
          color: "#c5c9cc",
        },
        style: { stroke: "#c5c9cc", strokeWidth: 1.4 },
        ...opts,
      });

    const runtime = data.runtimeComponents;
    const handoff = runtime?.handoff;
    const activeWorkers = data.tasks.filter((task) =>
      ["active", "pending", "waiting"].includes(task.status),
    ).length;
    const messages = data.sources.reduce((sum, source) => sum + source.count, 0);

    const teams = data.teams ?? [];
    const teamSpacing = 138;
    const teamCount = teams.length;
    const lastTeamY =
      teamCount > 0 ? 120 + ((teamCount - 1) / 2) * teamSpacing : 120;
    const supportY = Math.max(378, lastTeamY + 258);
    const canvasHeight = Math.max(
      410,
      410 + Math.max(0, teamCount - 1) * teamSpacing,
    );

    const definitionsById = new Map(
      data.definitions.map((definition) => [definition.id, definition]),
    );

    const teamStats = new Map<string, { workers: number; skills: number }>();
    const teamNodes = teams.map((team, i) => {
      const memberIds = [...new Set([team.triage, ...team.workers])].filter((id) =>
        definitionsById.has(id),
      );
      const skills = new Set<string>();
      for (const id of memberIds) {
        for (const skill of definitionsById.get(id)!.skills) skills.add(skill);
      }
      const stat = { workers: memberIds.length, skills: skills.size };
      teamStats.set(team.id, stat);
      return node(
        `team-${team.id}`,
        540,
        120 + (i - (teamCount - 1) / 2) * teamSpacing,
        {
          type: "teams",
          title: team.id,
          subtitle: tr("flow.teamMeta", {
            v0: stat.workers,
            v1: stat.skills,
          }),
          onOpen: () => onNavigate(`workers/${team.id}`),
        },
      );
    });

    // Main area: Connectors -> Router -> Teams -> Storage / Pump / Memory
    nodes.push(
      node("connectors", 0, 120, {
        type: "connectors",
        title: "Connectors",
        subtitle: tr("flow.archConnectorsSubtitle"),
        meta: tr("flow.messagesIn", { v0: messages }),
        tags: data.sources
          .slice(0, 3)
          .map((source) => sourceName(source.id, locale) ?? source.id),
        onOpen: () => onNavigate("connections"),
      }),
      node("router", 270, 120, {
        type: "router",
        title: "Router",
        subtitle: data.router.model,
        meta: data.router.active
          ? tr("flow.assigning")
          : tr("flow.routerMeta", {
              v0: data.router.runs.length,
              v1: data.router.queued,
            }),
        active: data.router.active,
        onOpen: () => onNavigate("router"),
      }),
      ...teamNodes,
      node("storage", 850, 0, {
        type: "storage",
        title: "Storage",
        subtitle: tr("flow.archStorageSubtitle"),
        meta: tr("flow.archStorageMeta"),
        onOpen: () => onNavigate("system"),
      }),
      node("pump", 850, 120, {
        type: "pump",
        title: "Pump",
        subtitle: tr("flow.archPumpSubtitle"),
        meta: tr("flow.archPumpMeta"),
        active: data.router.active || activeWorkers > 0,
        onOpen: () => onNavigate("system"),
      }),
      node("memory", 850, 240, {
        type: "memory",
        title: "Memory",
        subtitle: tr("flow.archMemorySubtitle"),
        meta: tr("flow.archMemoryMeta"),
        onOpen: () => onNavigate("memory"),
      }),
    );

    if (!teamCount) {
      nodes.push(
        node("teams", 540, 120, {
          type: "teams",
          title: "Teams",
          subtitle: tr("flow.teamMeta", { v0: 0, v1: 0 }),
          disabled: true,
        }),
      );
    }

    edge("connectors-router", "connectors", "router", {
      label: tr("flow.edgeIngress"),
      animated: data.router.active,
      style: { stroke: "#d48c74", strokeWidth: 1.6 },
    });
    for (const team of teams) {
      const teamId = `team-${team.id}`;
      edge(`router-${teamId}`, "router", teamId, {
        label: tr("flow.edgeRoute"),
        animated: data.router.active,
        style: { stroke: "#d48c74", strokeWidth: 1.6 },
      });
      edge(`${teamId}-pump`, teamId, "pump", {
        label: tr("flow.dispatch"),
        style: { stroke: "#d48c74", strokeWidth: 1.6 },
      });
    }
    if (!teamCount) {
      edge("router-teams", "router", "teams", {
        label: tr("flow.edgeRoute"),
        animated: data.router.active,
        style: { stroke: "#d48c74", strokeWidth: 1.6 },
      });
      edge("teams-pump", "teams", "pump", {
        label: tr("flow.dispatch"),
        style: { stroke: "#d48c74", strokeWidth: 1.6 },
      });
    }
    edge("pump-storage", "pump", "storage", {
      sourceHandle: "out-top",
      targetHandle: "in-bottom",
      label: tr("flow.edgeState"),
      style: { stroke: "#8fa9a1", strokeDasharray: "5 4" },
    });
    edge("pump-memory", "pump", "memory", {
      sourceHandle: "out-bottom",
      targetHandle: "in-top",
      label: tr("flow.edgeMemory"),
      style: { stroke: "#8fa9a1", strokeDasharray: "5 4" },
    });

    // Supporting services below the main flow.
    nodes.push({
      id: "support-divider",
      type: "divider",
      position: { x: 0, y: supportY - 26 },
      data: { label: tr("flow.archSupportLabel") },
      selectable: false,
      draggable: false,
    });
    nodes.push(
      node("handoff", 0, supportY, {
        type: "handoff",
        title: "Handoff",
        subtitle: tr("flow.archHandoffSubtitle"),
        meta: tr("flow.archHandoffMeta", {
          v0: handoff?.messageCount ?? 0,
          v1: handoff?.pending ?? 0,
        }),
        active: handoff?.active,
        onOpen: () => onNavigate("tasks"),
      }),
      node("scheduler", 270, supportY, {
        type: "scheduler",
        title: "Scheduler",
        subtitle: tr("flow.archSchedulerSubtitle"),
        meta: tr("flow.archSchedulerMeta", {
          v0: data.scheduler.enabled,
          v1: data.scheduler.running,
        }),
        active: data.scheduler.active,
        onOpen: () => onNavigate("schedules"),
      }),
      node("supervisor", 540, supportY, {
        type: "supervisor",
        title: "Supervisor",
        subtitle: tr("flow.archSupervisorSubtitle"),
        meta: tr("flow.archSupervisorMeta"),
        onOpen: () => onNavigate("system"),
      }),
      node("eventbus", 850, supportY, {
        type: "eventbus",
        title: "EventBus",
        subtitle: tr("flow.archEventBusSubtitle"),
        meta: tr("flow.messagesCount", { v0: data.events.length }),
        onOpen: () => onNavigate("tasks"),
      }),
    );

    edge("handoff-router", "handoff", "router", {
      sourceHandle: "out-top",
      targetHandle: "in-bottom",
      label: tr("flow.edgeHandoff"),
      animated: handoff?.active,
      style: { stroke: "#729c92", strokeDasharray: "5 5" },
    });
    edge("scheduler-connectors", "scheduler", "connectors", {
      sourceHandle: "out-top",
      targetHandle: "in-bottom",
      label: tr("flow.edgeSchedule"),
      style: { stroke: "#c3a879", strokeDasharray: "5 5" },
    });
    for (const team of teams) {
      edge(`supervisor-team-${team.id}`, "supervisor", `team-${team.id}`, {
        sourceHandle: "out-top",
        targetHandle: "in-bottom",
        label: tr("flow.edgeAbort"),
        style: { stroke: "#b99b8b", strokeDasharray: "5 5" },
      });
    }
    if (!teamCount) {
      edge("supervisor-teams", "supervisor", "teams", {
        sourceHandle: "out-top",
        targetHandle: "in-bottom",
        label: tr("flow.edgeAbort"),
        style: { stroke: "#b99b8b", strokeDasharray: "5 5" },
      });
    }
    edge("eventbus-pump", "eventbus", "pump", {
      sourceHandle: "out-top",
      targetHandle: "in-bottom",
      label: tr("flow.edgeEvents"),
      style: { stroke: "#8fa9a1", strokeDasharray: "5 5" },
    });

    return { nodes, edges, canvasHeight, teamStats };
  }, [data, onNavigate, locale]);

  if (compact)
    return (
      <div className="mobile-flow">
        <div className="mobile-flow-group">
          <span className="mobile-group-label">Connectors</span>
          <div className="mobile-sources">
            {data.sources.slice(0, 4).map((source) => (
              <button key={source.id} onClick={() => onNavigate("connections")}>
                <SourceIcon source={source.id} size={16} />
                <b>{sourceName(source.id, locale) ?? source.id}</b>
                <span>
                  {source.transport === "available"
                    ? tr("flow.messagesCount", { v0: source.count })
                    : sourceStatus(source)}
                </span>
              </button>
            ))}
          </div>
        </div>
        <div className="mobile-flow-arrow">
          <ArrowDownIcon size={17} />
          {tr("flow.edgeRoute")}{" "}
        </div>
        <div className="mobile-flow-group">
          <span className="mobile-group-label">Router → Teams</span>
          <button className="mobile-router" onClick={() => onNavigate("router")}>
            <span className="node-icon icon-router">
              <ArrowsSplitIcon size={20} />
            </span>
            <span>
              <strong>Router</strong>
              <small>
                {data.router.runs.length}
                {" "}{tr("flow.routerRoundsSuffix")}{" "}
                {data.router.active ? tr("flow.dispatching") : tr("common.waitingRequest")}
              </small>
            </span>
            <ArrowUpRightIcon size={16} />
          </button>
          <div className="mobile-workers">
            {data.teams?.length ? (
              data.teams.map((team) => {
                const stat = teamStats.get(team.id) ?? {
                  workers: 0,
                  skills: 0,
                };
                return (
                  <button
                    key={team.id}
                    onClick={() => onNavigate(`workers/${team.id}`)}
                  >
                    <RobotIcon size={18} />
                    <strong>{team.id}</strong>
                    <span>
                      {tr("flow.teamMeta", {
                        v0: stat.workers,
                        v1: stat.skills,
                      })}{" "}
                    </span>
                    <ArrowUpRightIcon size={14} />
                  </button>
                );
              })
            ) : (
              <button onClick={() => onNavigate("workers")}>
                <RobotIcon size={18} />
                <strong>Teams</strong>
                <span>{tr("flow.teamMeta", { v0: 0, v1: 0 })} </span>
                <ArrowUpRightIcon size={14} />
              </button>
            )}
          </div>
        </div>
        <div className="mobile-flow-arrow">
          <ArrowDownIcon size={17} />
          Storage / Pump / Memory{" "}
        </div>
        <div className="mobile-trio">
          <button onClick={() => onNavigate("system")}>
            <StackIcon size={17} />
            <strong>Storage</strong>
            <small>{tr("flow.archStorageSubtitle")}</small>
          </button>
          <button onClick={() => onNavigate("system")}>
            <CpuIcon size={17} />
            <strong>Pump</strong>
            <small>{tr("flow.archPumpSubtitle")}</small>
          </button>
          <button onClick={() => onNavigate("memory")}>
            <BrainIcon size={17} />
            <strong>Memory</strong>
            <small>{tr("flow.archMemorySubtitle")}</small>
          </button>
        </div>
        <div className="mobile-flow-divider">{tr("flow.archSupportLabel")}</div>
        <div className="mobile-support-grid">
          <button onClick={() => onNavigate("tasks")}>
            <GitBranchIcon size={16} />
            <strong>Handoff</strong>
          </button>
          <button onClick={() => onNavigate("schedules")}>
            <ClockIcon size={16} />
            <strong>Scheduler</strong>
          </button>
          <button onClick={() => onNavigate("system")}>
            <ShieldCheckIcon size={16} />
            <strong>Supervisor</strong>
          </button>
          <button onClick={() => onNavigate("tasks")}>
            <ActivityIcon size={16} />
            <strong>EventBus</strong>
          </button>
        </div>
      </div>
    );

  return (
    <div
      className="flow-canvas"
      style={canvasHeight > 410 ? { height: canvasHeight } : undefined}
    >
      {data.definitions.length > 3 && (
        <button
          className="canvas-catalog-link"
          onClick={() => onNavigate("workers")}
        >
          {tr("flow.catalogLink", { v0: data.definitions.length })}
          <ArrowUpRightIcon size={13} />
        </button>
      )}
      <ReactFlow
        ariaLabelConfig={{
          "controls.ariaLabel": tr("flow.canvasControls"),
          "controls.zoomIn.ariaLabel": tr("flow.zoomIn"),
          "controls.zoomOut.ariaLabel": tr("flow.zoomOut"),
          "controls.fitView.ariaLabel": tr("flow.fitView"),
          "handle.ariaLabel": tr("flow.handlePoint"),
        }}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.11 }}
        minZoom={0.35}
        maxZoom={1.5}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        zoomOnScroll={false}
        preventScrolling={false}
        proOptions={{ hideAttribution: false }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={19}
          size={1}
          color="#dce0df"
        />
        <Controls showInteractive={false} />
      </ReactFlow>
      <div className="canvas-caption">
        <ArrowsSplitIcon size={15} />
        <span>{tr("flow.archCaption")}</span>
      </div>
      <div className="canvas-legend">
        <span>
          <i className="legend-orange" />
          {tr("flow.legendCore")}{" "}
        </span>
        <span>
          <i className="legend-support" />
          {tr("flow.legendSupport")}{" "}
        </span>
      </div>
    </div>
  );
}
