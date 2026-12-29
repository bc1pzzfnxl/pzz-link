import { handleMcpRequest, mcpHealth } from "./handler.ts";
import type { McpEnv } from "./types.ts";

/**
 * Standalone Worker entry point for the pzz-link MCP endpoints.
 *
 * Attach Workers Routes for `/mcp` and `/mcp-private` (owned by the DNS/CI
 * track) so the viewer Worker keeps serving everything else. `/healthz` only
 * reports booleans (public enabled, private token configured) — never secrets.
 */
export default {
  async fetch(request: Request, env: McpEnv): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/healthz") return Response.json(mcpHealth(env));
    const response = await handleMcpRequest(request, env);
    if (response) return response;
    return Response.json(
      { error: "not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  },
};
