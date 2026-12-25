import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadCollection } from "../src/domain/collection.ts";
import { createMcpHttpApp } from "../src/mcp/http.ts";
import { MCP_PUBLIC_TOOL_NAMES, MCP_TOOL_NAMES } from "../src/mcp/server.ts";
import { createFixture, type Fixture, openReader, TEST_TOKEN } from "./helpers.ts";

type ClientLike = Client;
type ToolCallResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
};

async function callTool(
  client: ClientLike,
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

async function withPublicMcp(
  fn: (context: { client: Client; fixture: Fixture; url: string }) => Promise<void>,
  overrides: Parameters<typeof createFixture>[0] = {},
): Promise<void> {
  const fixture = createFixture(overrides);
  const reader = openReader(fixture.dbPath);
  const app = createMcpHttpApp({
    db: reader,
    config: { ...fixture.config, mcpToken: "" },
    access: "public",
  });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
  const url = `http://127.0.0.1:${server.port}/mcp`;
  const client = new Client({ name: "pzz-link-public-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url));
  try {
    await client.connect(transport);
    await fn({ client, fixture, url });
  } finally {
    await client.close().catch(() => {});
    server.stop(true);
    reader.close();
    fixture.cleanup();
  }
}

async function withMcp(
  fn: (context: { client: Client; fixture: Fixture; url: string }) => Promise<void>,
  overrides: Parameters<typeof createFixture>[0] = {},
): Promise<void> {
  const fixture = createFixture(overrides);
  const app = createMcpHttpApp({ db: fixture.db, config: fixture.config });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
  const url = `http://127.0.0.1:${server.port}/mcp`;
  const client = new Client({ name: "pzz-link-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
  });
  try {
    await client.connect(transport);
    await fn({ client, fixture, url });
  } finally {
    await client.close().catch(() => {});
    server.stop(true);
    fixture.cleanup();
  }
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${TEST_TOKEN}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...extra,
  };
}

describe("MCP HTTP transport", () => {
  test("requires the bearer token and validates sessions", async () => {
    const fixture = createFixture();
    const app = createMcpHttpApp({ db: fixture.db, config: fixture.config });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
    const url = `http://127.0.0.1:${server.port}/mcp`;
    const initBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "raw", version: "1" },
      },
    });
    try {
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
            body: initBody,
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: authHeaders({ Authorization: "Bearer wrong" }),
            body: initBody,
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: authHeaders({ "Mcp-Session-Id": "missing" }),
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(url, {
            method: "POST",
            headers: authHeaders(),
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          })
        ).status,
      ).toBe(400);
      expect(
        (await fetch(url, { method: "GET", headers: authHeaders({ "Mcp-Session-Id": "missing" }) }))
          .status,
      ).toBe(404);
      expect(
        (await fetch(url, { method: "POST", headers: authHeaders(), body: "{not json" })).status,
      ).toBe(400);
      expect((await app.request("/healthz")).status).toBe(200);
      expect(() =>
        createMcpHttpApp({ db: fixture.db, config: { ...fixture.config, mcpToken: "" } }),
      ).toThrow();
    } finally {
      server.stop(true);
      fixture.cleanup();
    }
  });

  test("speaks SSE JSON-RPC with Mcp-Session-Id like an MCP Streamable HTTP server", async () => {
    const fixture = createFixture();
    const app = createMcpHttpApp({ db: fixture.db, config: fixture.config });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
    const url = `http://127.0.0.1:${server.port}/mcp`;
    try {
      const init = await fetch(url, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "raw-curl", version: "1" },
          },
        }),
      });
      expect(init.status).toBe(200);
      expect(init.headers.get("content-type")).toContain("text/event-stream");
      const sessionId = init.headers.get("mcp-session-id");
      expect(sessionId).toBeTruthy();
      const initText = await init.text();
      const initData = initText
        .split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice(6);
      expect(JSON.parse(initData ?? "{}").result.serverInfo.name).toBe("pzz-link MCP");

      const initialized = await fetch(url, {
        method: "POST",
        headers: authHeaders({ "Mcp-Session-Id": sessionId ?? "" }),
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      expect(initialized.status).toBe(202);

      const list = await fetch(url, {
        method: "POST",
        headers: authHeaders({ "Mcp-Session-Id": sessionId ?? "" }),
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      const listText = await list.text();
      const payload = JSON.parse(
        listText
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .at(-1)
          ?.slice(6) ?? "{}",
      ) as { result?: { tools?: { name: string }[] } };
      expect(payload.result?.tools?.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);

      const call = await fetch(url, {
        method: "POST",
        headers: authHeaders({ "Mcp-Session-Id": sessionId ?? "" }),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "pzz_link_status", arguments: {} },
        }),
      });
      const callText = await call.text();
      const callPayload = JSON.parse(
        callText
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .at(-1)
          ?.slice(6) ?? "{}",
      ) as { result?: ToolCallResult };
      const status = callPayload.result?.structuredContent as
        | { ok: boolean; data: { items: number; tags: number; write_enabled: boolean } }
        | undefined;
      expect(status?.ok).toBe(true);
      expect(status?.data).toMatchObject({ items: 5, tags: 10, write_enabled: true });

      const deleted = await fetch(url, {
        method: "DELETE",
        headers: authHeaders({ "Mcp-Session-Id": sessionId ?? "" }),
      });
      expect(deleted.status).toBe(200);
      const afterClose = await fetch(url, {
        method: "POST",
        headers: authHeaders({ "Mcp-Session-Id": sessionId ?? "" }),
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
      });
      expect(afterClose.status).toBe(404);
    } finally {
      server.stop(true);
      fixture.cleanup();
    }
  });
});

describe("MCP tools", () => {
  test("lists the 18 compatible tools and answers read tools", async () => {
    await withMcp(async ({ client }) => {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
      const add = listed.tools.find((tool) => tool.name === "add_bookmark");
      expect(add?.inputSchema.required).toEqual(["url"]);
      const search = listed.tools.find((tool) => tool.name === "search_bookmarks");
      expect(search?.inputSchema.required).toEqual(["query"]);
      const list = listed.tools.find((tool) => tool.name === "list_bookmarks");
      expect(Object.keys(list?.inputSchema.properties ?? {})).toEqual(
        expect.arrayContaining(["tag", "limit", "offset", "sort", "untagged"]),
      );

      const status = await callTool(client, "pzz_link_status");
      expect(status).toMatchObject({
        ok: true,
        data: {
          items: 5,
          tags: 10,
          write_enabled: true,
          role: "owner",
          username: "pzz-link",
          version: "1.0.0-test",
          latest_version: "",
        },
      });

      // Duplicate URLs resolve to the newest item, matching the legacy MCP order.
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
        data: {
          id: 101,
          title: "TypeScript SQL",
          comments: "first note",
          tag_paths: ["Dev/Tooling/DB", "AI/Agents"],
        },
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

      const tag = await callTool(client, "get_tag", { tag: "Dev/Tooling/DB", include_items: true });
      expect(tag).toMatchObject({
        ok: true,
        data: { id: 3, path: "Dev/Tooling/DB", bookmarks: { total: 2 } },
      });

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
      const fileUrl = await callTool(client, "fetch_url_metadata", { url: "file:///etc/passwd" });
      expect(fileUrl).toMatchObject({ ok: false, code: "validation" });
    });
  });

  test("write tools add, update, tag, import and delete bookmarks", async () => {
    await withMcp(async ({ client, fixture }) => {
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
        data: { created: true, existing: false, url: "https://new.example/page" },
      });
      const newId = (added.data as { id: number }).id;
      expect(newId).toBe(106);

      const duplicate = await callTool(client, "add_bookmark", {
        url: "https://new.example/page?utm_source=test",
        fetch_metadata: false,
      });
      expect(duplicate).toMatchObject({
        ok: false,
        code: "duplicate",
        details: { id: newId, title: "New page" },
      });

      const existing = await callTool(client, "add_bookmark", {
        url: "https://new.example/page?utm_source=test",
        fetch_metadata: false,
        dedupe: "return_existing",
      });
      expect(existing).toEqual({ ok: true, data: { id: newId, created: false, existing: true } });

      const full = await callTool(client, "get_bookmark", { id: newId });
      expect(full).toMatchObject({
        ok: true,
        data: {
          id: newId,
          title: "New page",
          comments: "my note",
          image: "",
          tag_paths: ["Dev/Tooling/New"],
        },
      });

      const updated = await callTool(client, "update_bookmark", {
        id: newId,
        title: "Updated page",
        description: "Updated description",
        comments: "",
        tags: ["Design/Font"],
        create_missing_tags: false,
      });
      expect(updated).toMatchObject({
        ok: true,
        data: {
          id: newId,
          title: "Updated page",
          description: "Updated description",
          comments: "",
          tag_paths: ["Design/Font"],
        },
      });

      const addedTag = await callTool(client, "tag_bookmarks", {
        ids: [newId],
        add: ["Dev/Tooling/DB"],
      });
      expect(addedTag).toEqual({ ok: true, data: { updated: 1, mode: "add", tag_ids: [3] } });
      const afterAdd = await callTool(client, "get_bookmark", { id: newId });
      expect(afterAdd).toMatchObject({
        ok: true,
        data: { tag_paths: ["Dev/Tooling/DB", "Design/Font"] },
      });
      expect(typeof (afterAdd.data as { updated_at: string | null }).updated_at).toBe("string");

      const removedTag = await callTool(client, "tag_bookmarks", {
        ids: [newId],
        remove: ["Design/Font"],
      });
      expect(removedTag).toEqual({ ok: true, data: { updated: 1, mode: "remove", tag_ids: [6] } });
      const afterRemove = await callTool(client, "get_bookmark", { id: newId });
      expect(afterRemove).toMatchObject({ ok: true, data: { tag_paths: ["Dev/Tooling/DB"] } });

      const replaced = await callTool(client, "tag_bookmarks", {
        ids: [newId],
        replace: ["AI/Agents"],
      });
      expect(replaced).toEqual({ ok: true, data: { updated: 1, mode: "replace" } });
      const afterReplace = await callTool(client, "get_bookmark", { id: newId });
      expect(afterReplace).toMatchObject({ ok: true, data: { tag_paths: ["AI/Agents"] } });

      const badTagCall = await callTool(client, "tag_bookmarks", {
        ids: [newId],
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

      const exported = await callTool(client, "export_bookmarks", {
        format: "markdown",
        scope: "AI",
      });
      expect(exported).toMatchObject({ ok: true, data: { format: "markdown", count: 3 } });

      const dryDelete = await callTool(client, "delete_bookmarks", { ids: [newId, 999] });
      expect(dryDelete).toMatchObject({
        ok: true,
        data: {
          dry_run: true,
          missing: [999],
          would_delete: [{ id: newId, title: "Updated page" }],
        },
      });
      const deleted = await callTool(client, "delete_bookmarks", { ids: [newId], dry_run: false });
      expect(deleted).toEqual({
        ok: true,
        data: { dry_run: false, deleted: [newId], missing: [] },
      });
      expect(loadCollection(fixture.db).items).toHaveLength(5);

      const emptyDelete = await callTool(client, "delete_bookmarks", { ids: [] });
      expect(emptyDelete).toMatchObject({ ok: false, code: "validation" });
    });
  });

  test("import_bookmarks accepts canonical JSON and enforces local path policy", async () => {
    await withMcp(async ({ client, fixture }) => {
      const exported = await callTool(client, "export_bookmarks", { format: "json" });
      const content = (exported.data as { content: string }).content;
      const imported = await callTool(client, "import_bookmarks", {
        format: "json",
        content_base64: Buffer.from(content, "utf8").toString("base64"),
      });
      expect(imported).toEqual({ ok: true, data: { imported: 5, skipped: 0, tags: 10 } });
      expect(loadCollection(fixture.db).items).toHaveLength(10);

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
    });
  });

  test("write tools answer write_disabled when PZZ_LINK_MCP_ENABLE_WRITE is false", async () => {
    await withMcp(
      async ({ client, fixture }) => {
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
        const status = await callTool(client, "pzz_link_status");
        expect(status).toMatchObject({ ok: true, data: { write_enabled: false, role: "reader" } });
        const readable = await callTool(client, "list_bookmarks");
        expect(readable).toMatchObject({ ok: true, data: { total: 5 } });
        expect(loadCollection(fixture.db).items).toHaveLength(5);
      },
      { writeEnabled: false },
    );
  });
});

describe("MCP public read-only endpoint", () => {
  test("requires no token, exposes only read tools and reports reader capability", async () => {
    await withPublicMcp(async ({ client, fixture, url }) => {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual([...MCP_PUBLIC_TOOL_NAMES]);
      expect(listed.tools.some((tool) => tool.name === "add_bookmark")).toBe(false);
      expect(listed.tools.some((tool) => tool.name === "fetch_url_metadata")).toBe(false);

      const status = await callTool(client, "pzz_link_status");
      expect(status).toMatchObject({
        ok: true,
        data: { items: 5, tags: 10, write_enabled: false, role: "reader" },
      });
      const listedBookmarks = await callTool(client, "list_bookmarks", { limit: 1 });
      expect(listedBookmarks).toMatchObject({ ok: true, data: { total: 5 } });
      const exported = await callTool(client, "export_bookmarks", { format: "json" });
      expect(exported).toMatchObject({ ok: true, data: { format: "json", count: 5 } });

      // Public read tools see the shared reader; the app config may still say
      // writeEnabled=true, yet the public server reports reader capability.
      expect(fixture.config.writeEnabled).toBe(true);
      fixture.db.exec("DELETE FROM items WHERE id = 101");
      const afterDelete = await callTool(client, "list_bookmarks", { limit: 100 });
      expect(afterDelete).toMatchObject({ ok: true, data: { total: 4 } });

      const health = await fetch(new URL("/healthz", url));
      expect(await health.json()).toEqual({ ok: true, service: "pzz-link-mcp-public" });
    });
  });

  test("does not accept write tool calls even over raw JSON-RPC", async () => {
    const fixture = createFixture();
    const reader = openReader(fixture.dbPath);
    const app = createMcpHttpApp({
      db: reader,
      config: fixture.config,
      access: "public",
    });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
    const url = `http://127.0.0.1:${server.port}/mcp`;
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    try {
      const init = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "raw-public", version: "1" },
          },
        }),
      });
      expect(init.status).toBe(200);
      const sessionId = init.headers.get("mcp-session-id") ?? "";
      await fetch(url, {
        method: "POST",
        headers: { ...headers, "Mcp-Session-Id": sessionId },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      const call = await fetch(url, {
        method: "POST",
        headers: { ...headers, "Mcp-Session-Id": sessionId },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "add_bookmark",
            arguments: {
              url: "https://example.org/public-attempt",
              title: "Nope",
              fetch_metadata: false,
            },
          },
        }),
      });
      const body = await call.text();
      expect(body).toMatch(/unknown tool|not found|invalid/i);
      expect(loadCollection(fixture.db).items).toHaveLength(5);
      expect(() =>
        reader.exec(
          "INSERT INTO tags (title, description, color, parent, pinned) VALUES ('x', '', 'gray', 0, 0)",
        ),
      ).toThrow();
    } finally {
      server.stop(true);
      reader.close();
      fixture.cleanup();
    }
  });
});
