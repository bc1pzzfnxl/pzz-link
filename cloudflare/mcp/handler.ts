import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { publicEndpointEnabled, verifyPrivateBearer, writeGateEnabled } from "./auth.ts";
import { createPzzMcpServer } from "./server.ts";
import type { McpAccess, McpEnv } from "./types.ts";

/**
 * Stateless Streamable HTTP handler for the Workers MCP endpoints.
 *
 * Routes:
 *   POST /mcp          public, no auth, 9 read-only tools
 *   POST /mcp-private  bearer token (Worker secret), 18 tools, write gate
 *
 * Design notes (see cloudflare/docs/mcp.md):
 * - One fresh McpServer + WebStandardStreamableHTTPServerTransport per request
 *   (`sessionIdGenerator: undefined`), so there is no in-memory session state,
 *   no `Mcp-Session-Id` response header and no GET SSE stream.
 * - JSON responses (`enableJsonResponse: true`) instead of per-request SSE:
 *   simpler on Workers, still spec-compliant (clients must accept both).
 * - Non-POST methods answer 405 with `Allow: POST`; GET/DELETE never redirect
 *   and never open an SSE stream.
 * - No 3xx from this handler: MCP clients (Hermes, TS SDK) do not reliably
 *   follow redirects and may drop Authorization across origins.
 * - Exact paths only: `/mcp/` and `/mcp-private/` return JSON 404 rather than
 *   redirecting, and unrelated paths return `null` so the caller's router can
 *   continue.
 */

export const WORKER_MCP_VERSION = "1.4.0";

/** Same default as the MCP SDK (4 MiB); protects the Worker from oversized JSON-RPC bodies. */
export const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;

function baseHeaders(extra: Record<string, string> = {}): Headers {
  const headers = new Headers(extra);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return headers;
}

function jsonResponse(
  status: number,
  body: unknown,
  extra: Record<string, string> = {},
): Response {
  const headers = baseHeaders({ "Content-Type": "application/json", ...extra });
  return new Response(JSON.stringify(body), { status, headers });
}

function jsonRpcErrorResponse(
  status: number,
  code: number,
  message: string,
  extra: Record<string, string> = {},
  emptyBody = false,
): Response {
  const headers = baseHeaders({ "Content-Type": "application/json", ...extra });
  if (emptyBody) return new Response(null, { status, headers });
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } }), {
    status,
    headers,
  });
}

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function handleEndpoint(
  request: Request,
  env: McpEnv,
  access: McpAccess,
): Promise<Response> {
  if (access === "private") {
    const auth = await verifyPrivateBearer(request.headers.get("authorization"), env);
    if (auth === "not_configured") {
      // Fail closed: no token configured means no access, never anonymous access.
      return jsonResponse(503, { error: "private_mcp_not_configured" }, { "Retry-After": "60" });
    }
    if (auth !== "ok") {
      return jsonResponse(
        401,
        { error: "unauthorized" },
        { "WWW-Authenticate": 'Bearer realm="pzz-link"' },
      );
    }
  }

  if (request.method !== "POST") {
    return jsonRpcErrorResponse(
      405,
      -32000,
      "Method not allowed.",
      { Allow: "POST" },
      request.method === "HEAD",
    );
  }

  if (!env.DB) {
    return jsonResponse(503, { error: "database_not_configured" });
  }

  const version = env.MCP_VERSION?.trim() || WORKER_MCP_VERSION;
  const siteUrl = env.MCP_SITE_URL?.trim() || new URL(request.url).origin;
  const writeEnabled = access === "private" && writeGateEnabled(env);
  const sseResponse = (env.MCP_RESPONSE_MODE ?? "").trim().toLowerCase() === "sse";

  const server = createPzzMcpServer({ db: env.DB, access, writeEnabled, version, siteUrl });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: !sseResponse,
    maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
  });
  await server.connect(transport);
  let response: Response;
  try {
    response = await transport.handleRequest(request);
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }

  if (!sseResponse || !response.body) {
    await server.close().catch(() => {});
    return withSecurityHeaders(response);
  }

  // SSE mode: the body is still streaming when handleRequest resolves, so the
  // transport must stay open until the client has consumed the stream.
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          await server.close().catch(() => {});
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
        await server.close().catch(() => {});
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => {});
      await server.close().catch(() => {});
    },
  });
  return withSecurityHeaders(
    new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    }),
  );
}

/**
 * Handle `/mcp` and `/mcp-private`. Returns `null` for any other path so the
 * Worker router can keep routing (static assets, viewer, health, ...).
 */
export async function handleMcpRequest(request: Request, env: McpEnv): Promise<Response | null> {
  const path = new URL(request.url).pathname;

  if (path === "/mcp") {
    if (!publicEndpointEnabled(env)) {
      return jsonResponse(404, { error: "not_found" });
    }
    return handleEndpoint(request, env, "public");
  }
  if (path === "/mcp-private") {
    return handleEndpoint(request, env, "private");
  }
  // Trailing slash / sub-paths: JSON 404, never a redirect and never an HTML fallback.
  if (path.startsWith("/mcp/") || path.startsWith("/mcp-private/")) {
    return jsonResponse(404, { error: "not_found" });
  }
  return null;
}

/** Health payload for the Worker's own `/healthz` route (kept separate from MCP paths). */
export function mcpHealth(env: McpEnv): { ok: true; mcp: { public: boolean; private: boolean } } {
  return {
    ok: true,
    mcp: {
      public: publicEndpointEnabled(env),
      private: Boolean(env.MCP_PRIVATE_TOKEN?.trim()),
    },
  };
}
