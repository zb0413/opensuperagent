import { t as tr, useLocale } from "../i18n";
import { memo, useMemo } from "react";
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
  GitBranchIcon,
  RobotIcon,
  MagnifyingGlassIcon,
  ArrowUpRightIcon,
} from "@phosphor-icons/react";
import type { Task, TaskGraphData, TaskGraphNode } from "../api";
import { shortId } from "../lib/presentation";
import { SourceIcon, Status } from "./shared";

type GraphNodeData = {
  task: Task;
  focused: boolean;
  onOpen: () => void;
  onFocus: () => void;
};
type GraphNode = Node<GraphNodeData, "task">;

const TaskNode = memo(function TaskNode({ data }: NodeProps<GraphNode>) {
  useLocale();
  return (
    <div
      className={`graph-node status-${data.task.status} ${data.focused ? "focused" : ""}`}
    >
      <Handle type="target" position={Position.Left} id="in" />
      <button
        type="button"
        className="graph-node-button"
        onClick={data.onOpen}
        aria-label={tr("graph.openTask", { v0: data.task.objective })}
      >
        <span className="graph-node-top">
          <span className="graph-node-icon">
            <GitBranchIcon size={17} />
          </span>
          <span className="graph-node-id">#{shortId(data.task.id)}</span>
          <Status status={data.task.status} />
        </span>
        <strong className="graph-node-objective">{data.task.objective}</strong>
        <span className="graph-node-footer">
          <span>
            <RobotIcon size={12} />
            {data.task.definition.id}
          </span>
          <SourceIcon source={data.task.source} size={13} />
          <ArrowUpRightIcon size={12} className="graph-node-open" />
        </span>
      </button>
      <button
        type="button"
        className="graph-node-focus"
        onClick={data.onFocus}
        aria-label={tr("graph.focusTask", { v0: shortId(data.task.id) })}
        title={tr("graph.focusTask", { v0: shortId(data.task.id) })}
      >
        <MagnifyingGlassIcon size={12} />
      </button>
      <Handle type="source" position={Position.Right} id="out" />
    </div>
  );
});

const nodeTypes = { task: TaskNode };

function layout(nodes: TaskGraphNode[]): Map<string, { x: number; y: number }> {
  const groups = new Map<number, TaskGraphNode[]>();
  for (const node of nodes) {
    const siblings = groups.get(node.depth) ?? [];
    siblings.push(node);
    groups.set(node.depth, siblings);
  }
  const depths = [...groups.keys()].sort((a, b) => a - b);
  const positions = new Map<string, { x: number; y: number }>();
  for (const depth of depths) {
    const siblings = (groups.get(depth) ?? []).sort((a, b) =>
      a.task.createdAt.localeCompare(b.task.createdAt),
    );
    siblings.forEach((node, index) => {
      positions.set(node.id, {
        x: depths.indexOf(depth) * 310,
        y: index * 158 - ((siblings.length - 1) * 158) / 2 + 220,
      });
    });
  }
  return positions;
}

export function TaskGraph({
  data,
  onTask,
  onFocus,
  compact = false,
}: {
  data: TaskGraphData;
  onTask: (id: string) => void;
  onFocus: (id: string) => void;
  compact?: boolean;
}) {
  const locale = useLocale();
  const { nodes, edges } = useMemo(() => {
    const positions = layout(data.nodes);
    const nodes: GraphNode[] = data.nodes.map((node) => ({
      id: node.id,
      type: "task",
      position: positions.get(node.id) ?? { x: 0, y: 0 },
      data: {
        task: node.task,
        focused: data.focusId === node.id,
        onOpen: () => onTask(node.id),
        onFocus: () => onFocus(node.id),
      },
    }));
    const labelled = new Set<string>();
    const edges: Edge[] = data.edges.map((edge) => {
      const parent = edge.kind === "parent";
      const label = parent ? tr("graph.edgeParent") : tr("graph.edgeSource");
      const showLabel = !labelled.has(edge.kind);
      labelled.add(edge.kind);
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: "smoothstep",
        label: showLabel ? label : undefined,
        labelStyle: { fill: "#6f726a", fontSize: 10 },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 15,
          height: 15,
          color: parent ? "#729c92" : "#c5c9cc",
        },
        style: {
          stroke: parent ? "#729c92" : "#c5c9cc",
          strokeWidth: parent ? 1.8 : 1.3,
          strokeDasharray: parent ? undefined : "5 5",
        },
      };
    });
    return { nodes, edges };
  }, [data, onTask, onFocus, locale]);

  return (
    <div className={`task-graph-canvas ${compact ? "compact" : ""}`}>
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
        fitViewOptions={{ padding: 0.16 }}
        minZoom={0.25}
        maxZoom={1.8}
        nodesConnectable={false}
        elementsSelectable={false}
        zoomOnScroll={false}
        preventScrolling={false}
        proOptions={{ hideAttribution: false }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={20}
          size={1}
          color="#dce0df"
        />
        <Controls showInteractive={false} />
      </ReactFlow>
      <div className="graph-legend">
        <span>
          <i className="legend-green" />
          {tr("graph.edgeParent")}{" "}
        </span>
        <span>
          <i className="legend-dashed" />
          {tr("graph.edgeSource")}{" "}
        </span>
      </div>
      {!compact && (
        <div className="graph-hint">
          {tr("graph.hint")}{" "}
          <ArrowUpRightIcon size={13} />
        </div>
      )}
    </div>
  );
}
