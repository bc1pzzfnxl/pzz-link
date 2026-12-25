#!/usr/bin/env bun
/**
 * Read-only smoke check for a running pzz-link MCP server.
 *
 * Usage:
 *   PZZ_LINK_MCP_ACCESS=private PZZ_LINK_MCP_URL=http://127.0.0.1:8090/mcp PZZ_LINK_MCP_TOKEN=... bun run mcp:verify
 *   PZZ_LINK_MCP_ACCESS=public  PZZ_LINK_MCP_URL=http://127.0.0.1:8091/mcp bun run mcp:verify
 *
 * It initializes a Streamable HTTP session, lists tools and calls three
 * read-only tools. It never writes to the collection.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MCP_PUBLIC_TOOL_NAMES, MCP_TOOL_NAMES } from "../src/mcp/server.ts";

const access = process.env.PZZ_LINK_MCP_ACCESS?.trim() === "public" ? "public" : "private";
const url =
  process.env.PZZ_LINK_MCP_URL?.trim() ||
  (access === "public" ? "http://127.0.0.1:8091/mcp" : "http://127.0.0.1:8090/mcp");
const token = process.env.PZZ_LINK_MCP_TOKEN?.trim() ?? "";
if (access === "private" && !token) {
  console.error("PZZ_LINK_MCP_TOKEN is required for the private MCP server.");
  process.exit(1);
}
const expectedTools = access === "public" ? MCP_PUBLIC_TOOL_NAMES : MCP_TOOL_NAMES;

type ToolResult = { isError?: boolean; structuredContent?: Record<string, unknown> };

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  const payload = result.structuredContent as Record<string, unknown> | undefined;
  if (payload?.ok !== true) {
    throw new Error(`${name} failed: ${JSON.stringify(payload ?? result)}`);
  }
  return payload.data as Record<string, unknown>;
}

const client = new Client({ name: "pzz-link-verify", version: "1.0.0" });
const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
});

try {
  await client.connect(transport);
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name);
  if (JSON.stringify(names) !== JSON.stringify([...expectedTools])) {
    throw new Error(
      `expected ${expectedTools.length} ${access} tools, got ${names.length}: ${names.join(", ")}`,
    );
  }

  const status = await call(client, "pzz_link_status");
  const tags = await call(client, "list_tags", { format: "flat", include_counts: false });
  const bookmarks = await call(client, "list_bookmarks", { limit: 1 });
  const first = (bookmarks.items as { id: number; title: string }[] | undefined)?.[0];
  console.log(
    JSON.stringify(
      {
        ok: true,
        endpoint: url,
        access,
        server: "pzz-link MCP",
        version: status.version,
        write_enabled: status.write_enabled,
        items: status.items,
        tags: status.tags,
        listed_tags: (tags.tags as unknown[]).length,
        sample_bookmark: first ? { id: first.id, title: first.title } : null,
        tools: names.length,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(`verify failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
