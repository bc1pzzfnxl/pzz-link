import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { handleMcpRequest } from "../handler.ts";
import { MCP_PUBLIC_TOOL_NAMES, MCP_TOOL_NAMES } from "../server.ts";
import type { McpEnv } from "../types.ts";
import { createMockD1, type MockD1 } from "./d1-mock.ts";

const TOKEN = "test-token-0123456789";
const PREVIOUS_TOKEN = "previous-token-0123456789";

type ToolCallResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
};

type Context = { env: McpEnv; mock: MockD1; base: string };

async function withMcp(
  envOverrides: Partial<McpEnv>,
  fn: (context: Context) => Promise<void>,
): Promise<void> {
  const mock = createMockD1();
  const env: McpEnv = {
    DB: mock.db,
    MCP_PRIVATE_TOKEN: TOKEN,
    MCP_WRITE_ENABLED: "true",
    MCP_VERSION: "1.4.0-test",
    MCP_SITE_URL: "https://pzz.example",
    ...envOverrides,
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) =>
      (await handleMcpRequest(request, env)) ?? new Response("not found", { status: 404 }),
  });
  try {
    await fn({ env, mock, base: `http://127.0.0.1:${server.port}` });
  } finally {
    server.stop(true);
    mock.close();
  }
}

async function connect(url: string, token?: string): Promise<Client> {
  const client = new Client({ name: "pzz-link-worker-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(url),
    token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : undefined,
  );
  await client.connect(transport);
  return client;
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const result = (await client.callTool({ name, arguments: args })) as ToolCallResult;
  expect(result.isError ?? false).toBe(false);
  expect(result.structuredContent).toBeDefined();
  const text = result.content?.[0]?.text ?? "";
  expect(JSON.parse(text)).toEqual(result.structuredContent as Record<string, unknown>);
  return result.structuredContent as Record<string, unknown>;
}

function rpcHeaders(token?: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

function initBody(protocolVersion = "2025-11-25") {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "raw-test", version: "1" },
    },
  };
}

async function postRpc(
  base: string,
  path: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<Response> {
  return fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

function itemCount(mock: MockD1): number {
  return Number((mock.sqlite.query("SELECT COUNT(*) AS count FROM items").get() as { count: number }).count);
}

describe("Workers MCP public endpoint (/mcp)", () => {
  test("no auth, 9 read-only tools, reader status, write calls rejected", async () => {
    await withMcp({}, async ({ mock, base }) => {
      const client = await connect(`${base}/mcp`);
      try {
        const listed = await client.listTools();
        expect(listed.tools.map((tool) => tool.name)).toEqual([...MCP_PUBLIC_TOOL_NAMES]);
        expect(listed.tools.some((tool) => tool.name === "add_bookmark")).toBe(false);
        expect(listed.tools.some((tool) => tool.name === "fetch_url_metadata")).toBe(false);

        const status = await callTool(client, "pzz_link_status");
        expect(status).toMatchObject({
          ok: true,
          data: {
            items: 5,
            tags: 10,
            write_enabled: false,
            role: "reader",
            version: "1.4.0-test",
            base_url: "https://pzz.example",
          },
        });

        const listedBookmarks = await callTool(client, "list_bookmarks", { limit: 1 });
        expect(listedBookmarks).toMatchObject({ ok: true, data: { total: 5 } });
        const exported = await callTool(client, "export_bookmarks", { format: "json" });
        expect(exported).toMatchObject({ ok: true, data: { format: "json", count: 5 } });
      } finally {
        await client.close().catch(() => {});
      }

      // Raw JSON-RPC write attempt on the public endpoint must fail and not touch D1.
      const init = await postRpc(base, "/mcp", initBody(), rpcHeaders());
      expect(init.status).toBe(200);
      const call = await postRpc(
        base,
        "/mcp",
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "add_bookmark",
            arguments: { url: "https://example.org/public-attempt", title: "Nope", fetch_metadata: false },
          },
        },
        rpcHeaders(),
      );
      const body = await call.text();
      expect(body).toMatch(/unknown tool|not found|invalid/i);
      expect(itemCount(mock)).toBe(5);
    });
  });

  test("can be disabled explicitly and never redirects", async () => {
    await withMcp({ MCP_PUBLIC_ENABLED: "false" }, async ({ base }) => {
      const res = await postRpc(base, "/mcp", initBody(), rpcHeaders());
      expect(res.status).toBe(404);
      expect(res.headers.get("location")).toBeNull();
      expect(await res.json()).toEqual({ error: "not_found" });
    });
  });
});

describe("Workers MCP private endpoint (/mcp-private)", () => {
  test("bearer auth, fail-closed, rotation, 405s, no redirects, no session header", async () => {
    await withMcp({}, async ({ base }) => {
      const noAuth = await postRpc(base, "/mcp-private", initBody(), {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      });
      expect(noAuth.status).toBe(401);
      expect(noAuth.headers.get("www-authenticate")).toContain("Bearer");
      expect(noAuth.headers.get("cache-control")).toBe("no-store");
      expect(noAuth.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await noAuth.json()).toEqual({ error: "unauthorized" });

      const wrong = await postRpc(base, "/mcp-private", initBody(), rpcHeaders("wrong-token"));
      expect(wrong.status).toBe(401);
      const basic = await postRpc(base, "/mcp-private", initBody(), {
        ...rpcHeaders(),
        Authorization: "Basic dXNlcjpwYXNz",
      });
      expect(basic.status).toBe(401);

      const init = await postRpc(base, "/mcp-private", initBody(), rpcHeaders(TOKEN));
      expect(init.status).toBe(200);
      expect(init.headers.get("content-type")).toContain("application/json");
      expect(init.headers.get("mcp-session-id")).toBeNull();
      expect(init.headers.get("location")).toBeNull();
      const initPayload = (await init.json()) as {
        result: { serverInfo: { name: string }; protocolVersion: string };
      };
      expect(initPayload.result.serverInfo.name).toBe("pzz-link MCP");
      expect(initPayload.result.protocolVersion).toBe("2025-11-25");

      const notif = await postRpc(
        base,
        "/mcp-private",
        { jsonrpc: "2.0", method: "notifications/initialized" },
        rpcHeaders(TOKEN),
      );
      expect(notif.status).toBe(202);

      // Stateless: tools/list works without any prior initialize on this request,
      // and a stale Mcp-Session-Id is ignored (no 404, no session header echoed).
      const list = await postRpc(
        base,
        "/mcp-private",
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        rpcHeaders(TOKEN, {
          "Mcp-Session-Id": "stale-session-from-bun-server",
          "MCP-Protocol-Version": "2025-11-25",
        }),
      );
      expect(list.status).toBe(200);
      expect(list.headers.get("mcp-session-id")).toBeNull();
      const listPayload = (await list.json()) as { result: { tools: { name: string }[] } };
      expect(listPayload.result.tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);

      for (const method of ["GET", "DELETE", "OPTIONS"]) {
        const res = await fetch(`${base}/mcp-private`, {
          method,
          headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json, text/event-stream" },
        });
        expect(res.status).toBe(405);
        expect(res.headers.get("allow")).toBe("POST");
        expect(res.headers.get("location")).toBeNull();
      }
      const head = await fetch(`${base}/mcp-private`, {
        method: "HEAD",
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(head.status).toBe(405);
      expect(await head.text()).toBe("");

      const noAccept = await postRpc(base, "/mcp-private", initBody(), {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN}`,
      });
      expect(noAccept.status).toBe(406);
      const badContentType = await fetch(`${base}/mcp-private`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          Accept: "application/json, text/event-stream",
          "Content-Type": "text/plain",
        },
        body: JSON.stringify(initBody()),
      });
      expect(badContentType.status).toBe(415);
      const badJson = await fetch(`${base}/mcp-private`, {
        method: "POST",
        headers: rpcHeaders(TOKEN),
        body: "{not json",
      });
      expect(badJson.status).toBe(400);
      const badVersion = await postRpc(
        base,
        "/mcp-private",
        { jsonrpc: "2.0", id: 3, method: "tools/list" },
        rpcHeaders(TOKEN, { "MCP-Protocol-Version": "1999-01-01" }),
      );
      expect(badVersion.status).toBe(400);

      for (const path of ["/mcp-private/", "/mcp/"]) {
        const res = await postRpc(base, path, initBody(), rpcHeaders(TOKEN));
        expect(res.status).toBe(404);
        expect(res.headers.get("location")).toBeNull();
        expect(await res.json()).toEqual({ error: "not_found" });
      }
    });
  });

  test("token rotation window and fail-closed when the secret is missing", async () => {
    await withMcp({ MCP_PRIVATE_TOKEN: TOKEN, MCP_PRIVATE_TOKEN_PREVIOUS: PREVIOUS_TOKEN }, async ({ base }) => {
      for (const token of [TOKEN, PREVIOUS_TOKEN]) {
        const res = await postRpc(base, "/mcp-private", initBody(), rpcHeaders(token));
        expect(res.status).toBe(200);
      }
      const unknown = await postRpc(base, "/mcp-private", initBody(), rpcHeaders("unknown-token"));
      expect(unknown.status).toBe(401);
    });

    await withMcp({ MCP_PRIVATE_TOKEN: TOKEN, MCP_PRIVATE_TOKEN_PREVIOUS: undefined }, async ({ base }) => {
      const res = await postRpc(base, "/mcp-private", initBody(), rpcHeaders(PREVIOUS_TOKEN));
      expect(res.status).toBe(401);
    });

    await withMcp(
      { MCP_PRIVATE_TOKEN: undefined, MCP_PRIVATE_TOKEN_PREVIOUS: undefined },
      async ({ base }) => {
        const withHeader = await postRpc(base, "/mcp-private", initBody(), rpcHeaders(TOKEN));
        expect(withHeader.status).toBe(503);
        expect(await withHeader.json()).toEqual({ error: "private_mcp_not_configured" });
        const withoutHeader = await postRpc(base, "/mcp-private", initBody(), {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        });
        expect(withoutHeader.status).toBe(503);
      },
    );
  });

  test("18 tools, read tools and write flows against the D1 mock", async () => {
    await withMcp({}, async ({ mock, base }) => {
      const client = await connect(`${base}/mcp-private`, TOKEN);
      try {
        const listed = await client.listTools();
        expect(listed.tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
        const add = listed.tools.find((tool) => tool.name === "add_bookmark");
        expect(add?.inputSchema.required).toEqual(["url"]);
        const search = listed.tools.find((tool) => tool.name === "search_bookmarks");
        expect(search?.inputSchema.required).toEqual(["query"]);

        const status = await callTool(client, "pzz_link_status");
        expect(status).toMatchObject({
          ok: true,
          data: { items: 5, tags: 10, write_enabled: true, role: "owner", version: "1.4.0-test" },
        });

        const bookmark = await callTool(client, "get_bookmark", {
          url: "https://sqltype.example/?a=1&b=2",
        });
        expect(bookmark).toMatchObject({
          ok: true,
          data: { id: 103, title: "Duplicate URL", comments: "", tag_paths: ["DB"] },
        });
        const firstBookmark = await callTool(client, "get_bookmark", { id: 101 });
        expect(firstBookmark).toMatchObject({
          ok: true,
          data: { id: 101, title: "TypeScript SQL", tag_paths: ["Dev/Tooling/DB", "AI/Agents"] },
        });
        const listedBookmarks = await callTool(client, "list_bookmarks", { tag: "Dev", limit: 1 });
        expect(listedBookmarks).toMatchObject({
          ok: true,
          data: { total: 2, limit: 1, has_more: true, items: [{ id: 105 }] },
        });
        const searched = await callTool(client, "search_bookmarks", { query: "agents" });
        expect(searched).toMatchObject({ ok: true, data: { total: 1, items: [{ id: 105 }] } });
        const tags = await callTool(client, "list_tags", { format: "tree" });
        expect(tags).toMatchObject({ ok: true, data: { total: 10 } });
        const tag = await callTool(client, "get_tag", {
          tag: "Dev/Tooling/DB",
          include_items: true,
        });
        expect(tag).toMatchObject({ ok: true, data: { id: 3, path: "Dev/Tooling/DB", bookmarks: { total: 2 } } });
        const stats = await callTool(client, "collection_stats");
        expect(stats).toMatchObject({
          ok: true,
          data: { items: 5, tags: 10, untagged: 1, duplicate_items: 1 },
        });
        const duplicates = await callTool(client, "find_duplicates");
        expect(duplicates).toMatchObject({
          ok: true,
          data: {
            total: 1,
            groups: [{ key: "https://sqltype.example?a=1&b=2", keeper: { id: 101 } }],
          },
        });
        const exported = await callTool(client, "export_bookmarks", { format: "json" });
        expect(exported).toMatchObject({ ok: true, data: { format: "json", count: 5 } });
        const missing = await callTool(client, "get_bookmark", { id: 9999 });
        expect(missing).toEqual({ ok: false, code: "not_found", message: "Bookmark not found" });
        const invalid = await callTool(client, "get_bookmark", {});
        expect(invalid).toMatchObject({ ok: false, code: "validation" });
        const ssrf = await callTool(client, "fetch_url_metadata", {
          url: "http://127.0.0.1:9/private",
        });
        expect(ssrf).toMatchObject({ ok: false, code: "validation" });
        const fileUrl = await callTool(client, "fetch_url_metadata", {
          url: "file:///etc/passwd",
        });
        expect(fileUrl).toMatchObject({ ok: false, code: "validation" });

        // Writes
        const added = await callTool(client, "add_bookmark", {
          url: "https://new.example/page",
          title: "New page",
          description: "Fresh bookmark",
          comments: "my note",
          tags: ["Dev/Tooling/New"],
          fetch_metadata: false,
        });
        expect(added).toMatchObject({
          ok: true,
          data: { created: true, existing: false, url: "https://new.example/page", id: 106 },
        });
        const duplicate = await callTool(client, "add_bookmark", {
          url: "https://new.example/page?utm_source=test",
          fetch_metadata: false,
        });
        expect(duplicate).toMatchObject({
          ok: false,
          code: "duplicate",
          details: { id: 106, title: "New page" },
        });
        const existing = await callTool(client, "add_bookmark", {
          url: "https://new.example/page?utm_source=test",
          fetch_metadata: false,
          dedupe: "return_existing",
        });
        expect(existing).toEqual({ ok: true, data: { id: 106, created: false, existing: true } });

        const updated = await callTool(client, "update_bookmark", {
          id: 106,
          title: "Updated page",
          description: "Updated description",
          comments: "",
          tags: ["Design/Font"],
          create_missing_tags: false,
        });
        expect(updated).toMatchObject({
          ok: true,
          data: { id: 106, title: "Updated page", tag_paths: ["Design/Font"] },
        });

        const addedTag = await callTool(client, "tag_bookmarks", {
          ids: [106],
          add: ["Dev/Tooling/DB"],
        });
        expect(addedTag).toEqual({ ok: true, data: { updated: 1, mode: "add", tag_ids: [3] } });
        const afterAdd = await callTool(client, "get_bookmark", { id: 106 });
        expect(afterAdd).toMatchObject({
          ok: true,
          data: { tag_paths: ["Dev/Tooling/DB", "Design/Font"] },
        });
        expect(typeof (afterAdd.data as { updated_at: string | null }).updated_at).toBe("string");

        const removedTag = await callTool(client, "tag_bookmarks", {
          ids: [106],
          remove: ["Design/Font"],
        });
        expect(removedTag).toEqual({ ok: true, data: { updated: 1, mode: "remove", tag_ids: [6] } });
        const replaced = await callTool(client, "tag_bookmarks", {
          ids: [106],
          replace: ["AI/Agents"],
        });
        expect(replaced).toEqual({ ok: true, data: { updated: 1, mode: "replace" } });
        const afterReplace = await callTool(client, "get_bookmark", { id: 106 });
        expect(afterReplace).toMatchObject({ ok: true, data: { tag_paths: ["AI/Agents"] } });

        const badTagCall = await callTool(client, "tag_bookmarks", {
          ids: [106],
          add: ["AI"],
          remove: ["Dev"],
        });
        expect(badTagCall).toMatchObject({ ok: false, code: "validation" });

        const createdTag = await callTool(client, "create_tag", {
          title: "Dev/Tooling/Extra",
          description: "Extra folder",
          color: "aqua",
          pinned: true,
        });
        expect(createdTag).toMatchObject({
          ok: true,
          data: { id: 12, title: "Extra", path: "Dev/Tooling/Extra" },
        });
        const extraTag = await callTool(client, "get_tag", { tag: "Dev/Tooling/Extra" });
        expect(extraTag).toMatchObject({
          ok: true,
          data: {
            id: 12,
            description: "Extra folder",
            color: "aqua",
            pinned: true,
            ancestors: [{ title: "Dev" }, { title: "Tooling" }],
          },
        });
        const movedTag = await callTool(client, "update_tag", {
          tag: "Dev/Tooling/Extra",
          title: "Renamed",
          parent: "AI",
          color: "red",
          pinned: false,
        });
        expect(movedTag).toEqual({ ok: true, data: { id: 12, path: "AI/Renamed" } });
        const tagDryRun = await callTool(client, "delete_tag", { tag: "AI/Renamed" });
        expect(tagDryRun).toEqual({
          ok: true,
          data: { dry_run: true, tags: [12], bookmarks: 0, mode: "detach" },
        });
        const tagDeleted = await callTool(client, "delete_tag", {
          tag: "AI/Renamed",
          dry_run: false,
        });
        expect(tagDeleted).toMatchObject({ ok: true, data: { dry_run: false, tags: [12] } });

        const dryDelete = await callTool(client, "delete_bookmarks", { ids: [106, 999] });
        expect(dryDelete).toMatchObject({
          ok: true,
          data: {
            dry_run: true,
            missing: [999],
            would_delete: [{ id: 106, title: "Updated page" }],
          },
        });
        const deleted = await callTool(client, "delete_bookmarks", {
          ids: [106],
          dry_run: false,
        });
        expect(deleted).toEqual({ ok: true, data: { dry_run: false, deleted: [106], missing: [] } });
        const emptyDelete = await callTool(client, "delete_bookmarks", { ids: [] });
        expect(emptyDelete).toMatchObject({ ok: false, code: "validation" });
        expect(itemCount(mock)).toBe(5);
      } finally {
        await client.close().catch(() => {});
      }
    });
  });

  test("import_bookmarks: canonical JSON roundtrip, path rejected, HTML not supported", async () => {
    await withMcp({}, async ({ mock, base }) => {
      const client = await connect(`${base}/mcp-private`, TOKEN);
      try {
        const exported = await callTool(client, "export_bookmarks", { format: "json" });
        const content = (exported.data as { content: string }).content;
        const imported = await callTool(client, "import_bookmarks", {
          format: "json",
          content_base64: Buffer.from(content, "utf8").toString("base64"),
        });
        expect(imported).toEqual({ ok: true, data: { imported: 5, skipped: 0, tags: 10 } });
        expect(itemCount(mock)).toBe(10);

        const pathImport = await callTool(client, "import_bookmarks", {
          format: "json",
          path: "/tmp/whatever.json",
        });
        expect(pathImport).toMatchObject({ ok: false, code: "validation" });
        const badFormat = await callTool(client, "import_bookmarks", {
          format: "xml",
          content_base64: "e30=",
        });
        expect(badFormat).toMatchObject({ ok: false, code: "validation" });
        const htmlImport = await callTool(client, "import_bookmarks", {
          format: "html",
          content_base64: "e30=",
        });
        expect(htmlImport).toMatchObject({ ok: false, code: "not_supported" });
      } finally {
        await client.close().catch(() => {});
      }
    });
  });

  test("write gate: disabled by default and for non-truthy values", async () => {
    for (const gate of [undefined, "false", "0", "banana"]) {
      await withMcp({ MCP_WRITE_ENABLED: gate }, async ({ mock, base }) => {
        const client = await connect(`${base}/mcp-private`, TOKEN);
        try {
          const listed = await client.listTools();
          expect(listed.tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
          const status = await callTool(client, "pzz_link_status");
          expect(status).toMatchObject({ ok: true, data: { write_enabled: false, role: "reader" } });

          for (const [name, args] of [
            ["add_bookmark", { url: "https://x.example/", title: "x", fetch_metadata: false }],
            ["update_bookmark", { id: 101, title: "x" }],
            ["delete_bookmarks", { ids: [101], dry_run: true }],
            ["tag_bookmarks", { ids: [101], add: ["AI"] }],
            ["create_tag", { title: "Nope" }],
            ["update_tag", { tag: "AI", title: "Nope" }],
            ["delete_tag", { tag: "AI", dry_run: true }],
            ["import_bookmarks", { format: "json", content_base64: "e30=" }],
          ] as const) {
            const result = await callTool(client, name, args as Record<string, unknown>);
            expect(result).toMatchObject({ ok: false, code: "write_disabled" });
          }
          const readable = await callTool(client, "list_bookmarks");
          expect(readable).toMatchObject({ ok: true, data: { total: 5 } });
          expect(itemCount(mock)).toBe(5);
        } finally {
          await client.close().catch(() => {});
        }
      });
    }
  });

  test("optional SSE response mode keeps the legacy data: wire shape without sessions", async () => {
    await withMcp({ MCP_RESPONSE_MODE: "sse" }, async ({ base }) => {
      const init = await postRpc(base, "/mcp-private", initBody(), rpcHeaders(TOKEN));
      expect(init.status).toBe(200);
      expect(init.headers.get("content-type")).toContain("text/event-stream");
      expect(init.headers.get("mcp-session-id")).toBeNull();
      const text = await init.text();
      const dataLine = text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .at(-1)
        ?.slice(6);
      const payload = JSON.parse(dataLine ?? "{}") as {
        result?: { serverInfo?: { name: string } };
      };
      expect(payload.result?.serverInfo?.name).toBe("pzz-link MCP");

      // The official TypeScript SDK client handles SSE responses as well.
      const client = await connect(`${base}/mcp-private`, TOKEN);
      try {
        const listed = await client.listTools();
        expect(listed.tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
        const status = await callTool(client, "pzz_link_status");
        expect(status).toMatchObject({ ok: true, data: { items: 5 } });
      } finally {
        await client.close().catch(() => {});
      }
    });
  });

  test("Hermes-compatible sequence: server/discover rejected, initialize 2025-11-25, JSON responses", async () => {
    await withMcp({}, async ({ base }) => {
      const discover = await postRpc(
        base,
        "/mcp-private",
        { jsonrpc: "2.0", id: 1, method: "server/discover", params: {} },
        rpcHeaders(TOKEN),
      );
      expect(discover.status).toBe(200);
      const discoverPayload = (await discover.json()) as { error?: { code: number } };
      expect(discoverPayload.error?.code).toBe(-32601);

      const init = await postRpc(
        base,
        "/mcp-private",
        {
          jsonrpc: "2.0",
          id: 2,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "hermes-agent", version: "0" },
          },
        },
        rpcHeaders(TOKEN),
      );
      expect(init.status).toBe(200);
      const initPayload = (await init.json()) as {
        result: { protocolVersion: string; serverInfo: { name: string; version: string }; capabilities: { tools?: unknown } };
      };
      expect(initPayload.result.protocolVersion).toBe("2025-11-25");
      expect(initPayload.result.serverInfo).toEqual({ name: "pzz-link MCP", version: "1.4.0-test" });
      expect(initPayload.result.capabilities.tools).toBeDefined();

      const notif = await postRpc(
        base,
        "/mcp-private",
        { jsonrpc: "2.0", method: "notifications/initialized" },
        rpcHeaders(TOKEN, { "MCP-Protocol-Version": "2025-11-25" }),
      );
      expect(notif.status).toBe(202);

      const call = await postRpc(
        base,
        "/mcp-private",
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "pzz_link_status", arguments: {} },
        },
        rpcHeaders(TOKEN, { "MCP-Protocol-Version": "2025-11-25" }),
      );
      expect(call.status).toBe(200);
      const callPayload = (await call.json()) as {
        result: { structuredContent: { ok: boolean; data: { items: number } } };
      };
      expect(callPayload.result.structuredContent.ok).toBe(true);
      expect(callPayload.result.structuredContent.data.items).toBe(5);

      const older = await postRpc(base, "/mcp-private", initBody("2025-06-18"), rpcHeaders(TOKEN));
      const olderPayload = (await older.json()) as { result: { protocolVersion: string } };
      expect(olderPayload.result.protocolVersion).toBe("2025-06-18");
    });
  });
});

describe("Workers MCP handler routing", () => {
  test("returns null for unrelated paths and sets hardening headers", async () => {
    const mock = createMockD1();
    try {
      const env: McpEnv = { DB: mock.db, MCP_PRIVATE_TOKEN: TOKEN };
      expect(await handleMcpRequest(new Request("https://pzz.example/other"), env)).toBeNull();
      expect(await handleMcpRequest(new Request("https://pzz.example/"), env)).toBeNull();

      const res = await handleMcpRequest(new Request("https://pzz.example/mcp", {
        method: "POST",
        headers: rpcHeaders(),
        body: JSON.stringify(initBody()),
      }), env);
      expect(res).not.toBeNull();
      expect(res?.status).toBe(200);
      expect(res?.headers.get("cache-control")).toBe("no-store");
      expect(res?.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res?.headers.get("access-control-allow-origin")).toBeNull();
      expect(res?.headers.get("mcp-session-id")).toBeNull();
    } finally {
      mock.close();
    }
  });
});
