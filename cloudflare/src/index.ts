import { handleMcpRequest, mcpHealth } from "../mcp/handler.ts";
import { createWebApp } from "../web/src/app.tsx";
import { SECURITY_HEADERS } from "../web/src/security.ts";
import type { ExecutionContextLike } from "../web/src/types.ts";
import type { WorkerEnv } from "./env.ts";

/**
 * Single Worker entry point for pzz-link.
 *
 * Routing order:
 *   1. `/healthz` (GET/HEAD): viewer + MCP booleans (never secrets).
 *   2. `/mcp`, `/mcp-private` and their sub-paths: stateless MCP handler.
 *      Exact paths only; trailing slashes/sub-paths answer JSON 404, never a
 *      redirect and never the viewer's HTML fallback.
 *   3. Everything else: the read-only viewer (Hono app, static assets are
 *      served by the Workers Assets layer before this Worker runs).
 *
 * No redirect is emitted by this router. `/mcp` and `/mcp-private` must stay
 * out of any edge redirect rule (see cloudflare/docs/mcp.md).
 */

const webApp = createWebApp();

function healthResponse(request: Request, env: WorkerEnv): Response {
  const { mcp } = mcpHealth(env);
  const body = JSON.stringify({ ok: true, service: "pzz-link", mcp });
  const headers = {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  };
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
}

export async function handleRequest(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionContextLike,
): Promise<Response> {
  const path = new URL(request.url).pathname;

  if (path === "/healthz" && (request.method === "GET" || request.method === "HEAD")) {
    return healthResponse(request, env);
  }

  const mcp = await handleMcpRequest(request, env);
  if (mcp) {
    // HEAD responses must not carry a body (401/404/503 paths included).
    if (request.method === "HEAD" && mcp.body !== null) {
      return new Response(null, {
        status: mcp.status,
        statusText: mcp.statusText,
        headers: mcp.headers,
      });
    }
    return mcp;
  }

  return webApp.fetch(
    request,
    env,
    ctx as unknown as Parameters<typeof webApp.fetch>[2],
  ) as Promise<Response>;
}

export default {
  fetch(request: Request, env: WorkerEnv, ctx: ExecutionContextLike): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
};
