#!/usr/bin/env bun
/**
 * Local dev/verification server for the Workers MCP module.
 *
 * Runs the real `handleMcpRequest` behind Bun.serve with an in-memory D1 mock
 * seeded like tests/helpers.ts. Used to check client compatibility with
 * scripts/verify-mcp.ts and the Hermes Python MCP client:
 *
 *   MCP_PRIVATE_TOKEN=... PORT=18090 bun cloudflare/mcp/tests/dev-server.ts
 *   PZZ_LINK_MCP_ACCESS=public PZZ_LINK_MCP_URL=http://127.0.0.1:18090/mcp bun run mcp:verify
 *   PZZ_LINK_MCP_ACCESS=private PZZ_LINK_MCP_URL=http://127.0.0.1:18090/mcp-private PZZ_LINK_MCP_TOKEN=... bun run mcp:verify
 *
 * Never point this at production data: it always uses the synthetic mock.
 */
import { handleMcpRequest, mcpHealth } from "../handler.ts";
import type { McpEnv } from "../types.ts";
import { createMockD1 } from "./d1-mock.ts";

const port = Number(process.env.PORT ?? 18090);
const mock = createMockD1();
const env: McpEnv = {
  DB: mock.db,
  MCP_PRIVATE_TOKEN: process.env.MCP_PRIVATE_TOKEN,
  MCP_PRIVATE_TOKEN_PREVIOUS: process.env.MCP_PRIVATE_TOKEN_PREVIOUS,
  MCP_WRITE_ENABLED: process.env.MCP_WRITE_ENABLED ?? "true",
  MCP_PUBLIC_ENABLED: process.env.MCP_PUBLIC_ENABLED,
  MCP_VERSION: process.env.MCP_VERSION ?? "1.4.0-local",
  MCP_SITE_URL: process.env.MCP_SITE_URL ?? `http://127.0.0.1:${port}`,
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch: async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/healthz") return Response.json(mcpHealth(env));
    return (
      (await handleMcpRequest(request, env)) ??
      Response.json({ error: "not_found" }, { status: 404 })
    );
  },
});

console.log(`pzz-link Workers MCP dev server (mock D1) listening on http://127.0.0.1:${server.port}`);
