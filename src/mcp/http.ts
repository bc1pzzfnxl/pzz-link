import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { type Context, Hono } from "hono";
import { createMcpServer, type McpContext } from "./server.ts";

function tokensMatch(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided).digest();
  const expectedDigest = createHash("sha256").update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function jsonRpcError(
  code: number,
  message: string,
): { jsonrpc: "2.0"; id: null; error: { code: number; message: string } } {
  return { jsonrpc: "2.0", id: null, error: { code, message } };
}

/**
 * Streamable HTTP MCP app. Stateful sessions (Mcp-Session-Id) and SSE/JSON
 * negotiation are handled by the official SDK transport, matching the
 * behaviour existing clients rely on (curl helpers, MCP SDK clients).
 * Only `/mcp` and `/healthz` are mounted; this app must be bound to the
 * internal MCP port, never to the public viewer port.
 */
// @lat: [[lat#MCP contract]]
export function createMcpHttpApp(ctx: McpContext): Hono {
  const access = ctx.access ?? "private";
  const publicMode = access === "public";
  if (!publicMode && !ctx.config.mcpToken) {
    throw new Error("PZZ_LINK_MCP_TOKEN is required to start the private MCP server");
  }
  const transports = new Map<string, WebStandardStreamableHTTPServerTransport>();
  const app = new Hono();

  app.get("/healthz", (c) =>
    c.json({ ok: true, service: publicMode ? "pzz-link-mcp-public" : "pzz-link-mcp" }),
  );

  if (!publicMode) {
    app.use("/mcp", async (c, next) => {
      const header = (c.req.header("authorization") ?? "").trim();
      const match = /^Bearer\s+(.+)$/i.exec(header);
      if (!match?.[1] || !tokensMatch(match[1], ctx.config.mcpToken)) {
        c.header("WWW-Authenticate", 'Bearer realm="pzz-link"');
        return c.json({ error: "unauthorized" }, 401);
      }
      await next();
      return undefined;
    });
  }

  app.post("/mcp", async (c) => {
    const sessionId = c.req.header("mcp-session-id");
    let transport = sessionId ? transports.get(sessionId) : undefined;
    if (sessionId && !transport) {
      return c.json(jsonRpcError(-32000, "Session not found"), 404);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(jsonRpcError(-32700, "Parse error"), 400);
    }

    if (!transport) {
      if (sessionId || !isInitializeRequest(body)) {
        return c.json(jsonRpcError(-32000, "Bad Request: No valid session ID provided"), 400);
      }
      const newTransport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (newSessionId) => {
          transports.set(newSessionId, newTransport);
        },
        onsessionclosed: (closedSessionId) => {
          transports.delete(closedSessionId);
        },
      });
      newTransport.onclose = () => {
        if (newTransport.sessionId) transports.delete(newTransport.sessionId);
      };
      const server = createMcpServer(ctx);
      await server.connect(newTransport);
      transport = newTransport;
    }

    return transport.handleRequest(c.req.raw, { parsedBody: body });
  });

  const handleSessionRequest = async (c: Context) => {
    const sessionId = c.req.header("mcp-session-id");
    const transport = sessionId ? transports.get(sessionId) : undefined;
    if (!transport) {
      return c.json(jsonRpcError(-32000, "Session not found"), 404);
    }
    return transport.handleRequest(c.req.raw);
  };

  app.get("/mcp", (c) => handleSessionRequest(c));
  app.delete("/mcp", (c) => handleSessionRequest(c));

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  return app;
}
