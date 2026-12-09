import { t as tr, useLocale } from "../i18n";
import { useEffect, useState } from "react";
import { api, type McpServerView } from "../api";

function statusClass(status: McpServerView["status"]): string {
  if (status === "connected") return "status-pill success";
  if (status === "failed") return "status-pill failed";
  if (status === "disabled") return "status-pill";
  return "status-pill warning";
}

function parameterSummary(schema: Record<string, unknown>): string {
  const properties = schema.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties))
    return "";
  return Object.entries(properties)
    .map(([name, value]) => {
      const type =
        value && typeof value === "object" && "type" in value
          ? String((value as { type?: unknown }).type ?? "any")
          : "any";
      return `${name}: ${type}`;
    })
    .join(", ");
}

export function McpServersPanel({ servers: provided }: { servers?: McpServerView[] | null }) {
  useLocale();
  const [fetched, setFetched] = useState<McpServerView[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (provided) return;
    let cancelled = false;
    api
      .mcpServers()
      .then((response) => {
        if (!cancelled) {
          setFetched(response.servers);
          setError("");
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [provided]);
  const servers = provided ?? fetched;

  return (
    <div className="settings-grid">
      <section className="panel settings-panel">
        <h2>{tr("mcp.title")}</h2>
        <p className="muted">{tr("mcp.description")}</p>
        {error && <div className="error-banner">{error}</div>}
        {!servers && !error && (
          <div className="loading-state">{tr("mcp.loading")}</div>
        )}
        {servers?.length === 0 && <p className="muted">{tr("mcp.empty")}</p>}
        {servers && servers.length > 0 && (
          <div className="mcp-server-list">
            {servers.map((server) => (
              <div key={server.name} className="panel settings-panel mcp-server-card">
                <h2>
                  <code>{server.name}</code>{" "}
                  <span className={statusClass(server.status)}>
                    {tr(`mcp.status.${server.status}`)}
                  </span>
                </h2>
                {server.description && <p className="muted">{server.description}</p>}
                <dl>
                  <dt>{tr("mcp.transport")}</dt>
                  <dd>
                    {server.transport.type === "stdio" ? (
                      <code>
                        {server.transport.command}
                        {server.transport.args?.length
                          ? ` ${server.transport.args.join(" ")}`
                          : ""}
                      </code>
                    ) : (
                      <code>{server.transport.url}</code>
                    )}
                  </dd>
                  {server.transport.type === "stdio" ? (
                    <>
                      {server.transport.cwd && (
                        <>
                          <dt>{tr("mcp.cwd")}</dt>
                          <dd><code>{server.transport.cwd}</code></dd>
                        </>
                      )}
                      <dt>{tr("mcp.credentials")}</dt>
                      <dd>{server.transport.hasEnv ? tr("mcp.configured") : tr("mcp.none")}</dd>
                    </>
                  ) : (
                    <>
                      <dt>{tr("mcp.protocol")}</dt>
                      <dd>{server.transport.type.toUpperCase()}</dd>
                      <dt>{tr("mcp.credentials")}</dt>
                      <dd>
                        {server.transport.hasHeaders ? tr("mcp.configured") : tr("mcp.none")}
                      </dd>
                    </>
                  )}
                </dl>
                {server.error && <div className="error-banner">{server.error}</div>}
                <h3>{tr("mcp.tools")}</h3>
                {server.tools.length === 0 ? (
                  <p className="muted">{tr("mcp.noTools")}</p>
                ) : (
                  <ul className="mcp-tool-list">
                    {server.tools.map((tool) => {
                      const signature = parameterSummary(tool.inputSchema);
                      return (
                        <li className="mcp-tool-item" key={tool.exposedName}>
                          <div className="mcp-tool-head">
                            <code>{tool.exposedName}</code>
                            {signature && (
                              <span className="mcp-tool-signature">({signature})</span>
                            )}
                            {tool.description && (
                              <span className="muted"> — {tool.description}</span>
                            )}
                          </div>
                          <details className="mcp-tool-schema">
                            <summary>{tr("mcp.schema")}</summary>
                            <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
                          </details>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
