import { z } from "zod";

/** Server names become part of the `mcp__<server>__<tool>` tool namespace. */
export const MCP_SERVER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
export const MCP_TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]+$/;

const StdioTransportSchema = z.object({
  type: z.literal("stdio"),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
});

const EndpointSchema = z.string().refine(
  (value) => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  },
  "MCP endpoint must be an http(s) URL",
);

const HttpTransportSchema = z.object({
  type: z.literal("http"),
  url: EndpointSchema,
  headers: z.record(z.string(), z.string()).optional(),
});

const SseTransportSchema = z.object({
  type: z.literal("sse"),
  url: EndpointSchema,
  headers: z.record(z.string(), z.string()).optional(),
});

export const McpTransportSchema = z.discriminatedUnion("type", [
  StdioTransportSchema,
  HttpTransportSchema,
  SseTransportSchema,
]);

export const McpServerSchema = z.object({
  name: z
    .string()
    .regex(MCP_SERVER_NAME_PATTERN, "MCP server name must match ^[A-Za-z][A-Za-z0-9_-]*$"),
  description: z.string().optional(),
  enabled: z.boolean().default(true),
  transport: McpTransportSchema,
});

export const McpServersSchema = z
  .array(McpServerSchema)
  .superRefine((servers, ctx) => {
    const seen = new Set<string>();
    for (const [index, server] of servers.entries()) {
      if (seen.has(server.name)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "name"],
          message: `Duplicate MCP server name: ${server.name}`,
        });
      }
      seen.add(server.name);
    }
  });

export type McpTransportConfig = z.infer<typeof McpTransportSchema>;
export type McpServerConfig = z.infer<typeof McpServerSchema>;
