import { t as tr, useLocale } from "../i18n";
import type { McpServerView } from "../api";
import {
  CheckCircleIcon,
  PlugsConnectedIcon,
  WrenchIcon,
} from "@phosphor-icons/react";
import { McpServersPanel } from "../components/McpServersPanel";
import { PageHeading } from "../components/shared";

export function McpPage({ servers }: { servers?: McpServerView[] | null }) {
  useLocale();
  const list = servers ?? [];
  const connected = list.filter((server) => server.status === "connected").length;
  const methods = list.reduce((total, server) => total + server.tools.length, 0);

  return (
    <>
      <PageHeading
        eyebrow="MCP"
        title={tr("mcp.pageTitle")}
        description={tr("mcp.pageDescription")}
      />
      <div className="stats-strip mcp-stats">
        <div className="stat">
          <div>
            <span>{tr("mcp.statServers")}</span>
            <PlugsConnectedIcon size={18} />
          </div>
          <strong>{list.length.toString().padStart(2, "0")}</strong>
          <p>{tr("mcp.statServersDetail")}</p>
        </div>
        <div className="stat">
          <div>
            <span>{tr("mcp.statConnected")}</span>
            <CheckCircleIcon size={18} />
          </div>
          <strong>{connected.toString().padStart(2, "0")}</strong>
          <p>{tr("mcp.statConnectedDetail")}</p>
        </div>
        <div className="stat">
          <div>
            <span>{tr("mcp.statMethods")}</span>
            <WrenchIcon size={18} />
          </div>
          <strong>{methods.toString().padStart(2, "0")}</strong>
          <p>{tr("mcp.statMethodsDetail")}</p>
        </div>
      </div>
      <McpServersPanel servers={list} />
    </>
  );
}
