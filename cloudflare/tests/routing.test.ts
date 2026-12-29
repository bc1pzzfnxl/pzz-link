import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { handleRequest } from "../src/index.ts";
import type { WorkerEnv } from "../src/env.ts";
import { MCP_PUBLIC_TOOL_NAMES, MCP_TOOL_NAMES } from "../mcp/server.ts";
import { createMockD1, type MockD1 } from "../mcp/tests/d1-mock.ts";
import { FakeR2 } from "../web/test/helpers.ts";
import type { ExecutionContextLike } from "../web/src/types.ts";

const TOKEN = "test-token-0123456789";
const PREVIOUS_TOKEN = "previous-token-0123456789";

type Harness = {
  mock: MockD1;
  env: WorkerEnv;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  cleanup: () => void;
};

function createWorkerHarness(overrides: Partial<WorkerEnv> = {}): Harness {
  const mock = createMockD1();
  const env = {
    DB: mock.db,
    IMAGES: new FakeR2(),
    MCP_PRIVATE_TOKEN: TOKEN,
    MCP_WRITE_ENABLED: "false",
    MCP_PUBLIC_ENABLED: "true",
    MCP_RESPONSE_MODE: "json",
    MCP_VERSION: "1.4.0-test",
    SITE_NAME: "pzz-link",
    VERSION: "1.0.0-test",
    INSTANT_UI: "off",
    ...overrides,
  } as unknown as WorkerEnv;
  const ctx: ExecutionContextLike = {
    waitUntil(): void {
      // no-op
    },
    passThroughOnException(): void {
      // no-op
    },
  };
  return {
    mock,
    env,
    request: (path, init) =>
      handleRequest(new Request(`https://pzz.example${path}`, init), env, ctx),
    cleanup: () => mock.close(),
  };
}

function rpcHeaders(token?: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

function initBody() {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "worker-routing-test", version: "1" },
    },
  };
}

async function postRpc(
  h: Harness,
  path: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<Response> {
  return h.request(path, { method: "POST", headers, body: JSON.stringify(body) });
}

async function listTools(h: Harness, path: string, token?: string): Promise<string[]> {
  const res = await postRpc(
    h,
    path,
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    rpcHeaders(token),
  );
  expect(res.status).toBe(200);
  const payload = (await res.json()) as { result: { tools: { name: string }[] } };
  return payload.result.tools.map((tool) => tool.name);
}

async function callTool(
  h: Harness,
  path: string,
  token: string | undefined,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const res = await postRpc(
    h,
    path,
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } },
    rpcHeaders(token),
  );
  expect(res.status).toBe(200);
  const payload = (await res.json()) as {
    result?: { structuredContent?: Record<string, unknown>; content?: { text?: string }[] };
  };
  const structured = payload.result?.structuredContent;
  if (structured) return structured;
  const text = payload.result?.content?.[0]?.text ?? "{}";
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Unknown tool / transport-level tool error: keep the raw message.
    return { ok: false, raw: text };
  }
}

function itemCount(mock: MockD1): number {
  return Number(
    (mock.sqlite.query("SELECT COUNT(*) AS count FROM items").get() as { count: number }).count,
  );
}

function expectNoRedirectOrSession(response: Response): void {
  expect(response.headers.get("location")).toBeNull();
  expect(response.headers.get("mcp-session-id")).toBeNull();
}

describe("single Worker routing (pzz-link)", () => {
  test("viewer routes and combined /healthz still work; secrets never leak", async () => {
    const h = createWorkerHarness();
    try {
      const home = await h.request("/");
      expect(home.status).toBe(200);
      expect(home.headers.get("content-type")).toContain("text/html");
      expect(home.headers.get("content-security-policy")).toContain("script-src 'self'");
      expect(await home.text()).toContain("pzz-link");

      const health = await h.request("/healthz");
      expect(health.status).toBe(200);
      expect(health.headers.get("cache-control")).toBe("no-store");
      expect(health.headers.get("x-content-type-options")).toBe("nosniff");
      const healthText = await health.text();
      expect(JSON.parse(healthText)).toEqual({
        ok: true,
        service: "pzz-link",
        mcp: { public: true, private: true },
      });
      expect(healthText).not.toContain(TOKEN);

      const head = await h.request("/healthz", { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe("");
      expect(head.headers.get("content-type")).toContain("application/json");

      const postHealth = await h.request("/healthz", { method: "POST" });
      expect(postHealth.status).toBe(405);
      expect(postHealth.headers.get("allow")).toBe("GET, HEAD");

      const postHome = await h.request("/", { method: "POST" });
      expect(postHome.status).toBe(405);
      expect(postHome.headers.get("allow")).toBe("GET, HEAD");

      const missing = await h.request("/not-a-real-page");
      expect(missing.status).toBe(404);
      expect(missing.headers.get("content-type")).toContain("text/html");
    } finally {
      h.cleanup();
    }
  });

  test("public /mcp: 9 read-only tools, no auth, no session, no redirect", async () => {
    const h = createWorkerHarness();
    try {
      const init = await postRpc(h, "/mcp", initBody(), rpcHeaders());
      expect(init.status).toBe(200);
      expect(init.headers.get("content-type")).toContain("application/json");
      expect(init.headers.get("cache-control")).toBe("no-store");
      expect(init.headers.get("x-content-type-options")).toBe("nosniff");
      expectNoRedirectOrSession(init);

      const tools = await listTools(h, "/mcp");
      expect(tools).toEqual([...MCP_PUBLIC_TOOL_NAMES]);
      expect(tools).toHaveLength(9);
      expect(tools).not.toContain("add_bookmark");
      expect(tools).not.toContain("fetch_url_metadata");

      const status = await callTool(h, "/mcp", undefined, "pzz_link_status");
      expect(status).toMatchObject({
        ok: true,
        data: { items: 5, tags: 10, write_enabled: false, role: "reader" },
      });

      const writeAttempt = await callTool(h, "/mcp", undefined, "add_bookmark", {
        url: "https://public.example/nope",
        title: "Nope",
        fetch_metadata: false,
      });
      expect(writeAttempt).toMatchObject({ ok: false });
      expect(itemCount(h.mock)).toBe(5);

      for (const method of ["GET", "DELETE", "OPTIONS", "PUT", "PATCH"]) {
        const res = await h.request("/mcp", { method });
        expect(res.status).toBe(405);
        expect(res.headers.get("allow")).toBe("POST");
        expect(res.headers.get("content-type")).toContain("application/json");
        expectNoRedirectOrSession(res);
      }
      const head = await h.request("/mcp", { method: "HEAD" });
      expect(head.status).toBe(405);
      expect(await head.text()).toBe("");

      for (const path of ["/mcp/", "/mcp/extra", "/mcp-private/", "/mcp-private/extra"]) {
        const res = await postRpc(h, path, initBody(), rpcHeaders(TOKEN));
        expect(res.status).toBe(404);
        expect(res.headers.get("content-type")).toContain("application/json");
        expect(await res.json()).toEqual({ error: "not_found" });
        expectNoRedirectOrSession(res);
      }
    } finally {
      h.cleanup();
    }
  });

  test("public /mcp can be disabled explicitly without redirecting", async () => {
    const h = createWorkerHarness({ MCP_PUBLIC_ENABLED: "false" });
    try {
      const post = await postRpc(h, "/mcp", initBody(), rpcHeaders());
      expect(post.status).toBe(404);
      expect(await post.json()).toEqual({ error: "not_found" });
      expectNoRedirectOrSession(post);

      const get = await h.request("/mcp");
      expect(get.status).toBe(404);
      expect(get.headers.get("content-type")).toContain("application/json");
      expectNoRedirectOrSession(get);

      const health = await h.request("/healthz");
      expect(await health.json()).toEqual({
        ok: true,
        service: "pzz-link",
        mcp: { public: false, private: true },
      });
    } finally {
      h.cleanup();
    }
  });

  test("private /mcp-private: 18 tools, 401/503, 405, rotation, no session, no redirect", async () => {
    const h = createWorkerHarness();
    try {
      const noAuth = await postRpc(h, "/mcp-private", initBody(), {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      });
      expect(noAuth.status).toBe(401);
      expect(noAuth.headers.get("www-authenticate")).toContain("Bearer");
      expect(noAuth.headers.get("cache-control")).toBe("no-store");
      expect(await noAuth.json()).toEqual({ error: "unauthorized" });
      expectNoRedirectOrSession(noAuth);

      const wrong = await postRpc(h, "/mcp-private", initBody(), rpcHeaders("wrong-token"));
      expect(wrong.status).toBe(401);
      expectNoRedirectOrSession(wrong);

      const init = await postRpc(h, "/mcp-private", initBody(), rpcHeaders(TOKEN));
      expect(init.status).toBe(200);
      expect(init.headers.get("content-type")).toContain("application/json");
      expectNoRedirectOrSession(init);

      const tools = await listTools(h, "/mcp-private", TOKEN);
      expect(tools).toEqual([...MCP_TOOL_NAMES]);
      expect(tools).toHaveLength(18);

      // A stale session id from the old Bun server is ignored, never echoed.
      const stale = await postRpc(
        h,
        "/mcp-private",
        { jsonrpc: "2.0", id: 4, method: "tools/list" },
        rpcHeaders(TOKEN, { "Mcp-Session-Id": "stale-session-from-bun-server" }),
      );
      expect(stale.status).toBe(200);
      expectNoRedirectOrSession(stale);

      for (const method of ["GET", "DELETE", "OPTIONS"]) {
        const res = await h.request("/mcp-private", {
          method,
          headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json, text/event-stream" },
        });
        expect(res.status).toBe(405);
        expect(res.headers.get("allow")).toBe("POST");
        expect(res.headers.get("content-type")).toContain("application/json");
        expectNoRedirectOrSession(res);
      }
      const head = await h.request("/mcp-private", {
        method: "HEAD",
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(head.status).toBe(405);
      expect(await head.text()).toBe("");

      // Auth is checked before the method: unauthenticated GET is 401, not 405.
      const unauthGet = await h.request("/mcp-private", { method: "GET" });
      expect(unauthGet.status).toBe(401);
      expectNoRedirectOrSession(unauthGet);

      // HEAD never carries a body, even on the 401 path.
      const unauthHead = await h.request("/mcp-private", { method: "HEAD" });
      expect(unauthHead.status).toBe(401);
      expect(await unauthHead.text()).toBe("");
      expectNoRedirectOrSession(unauthHead);
    } finally {
      h.cleanup();
    }

    const rotation = createWorkerHarness({
      MCP_PRIVATE_TOKEN: TOKEN,
      MCP_PRIVATE_TOKEN_PREVIOUS: PREVIOUS_TOKEN,
    });
    try {
      for (const token of [TOKEN, PREVIOUS_TOKEN]) {
        const res = await postRpc(rotation, "/mcp-private", initBody(), rpcHeaders(token));
        expect(res.status).toBe(200);
        expectNoRedirectOrSession(res);
      }
      const unknown = await postRpc(rotation, "/mcp-private", initBody(), rpcHeaders("unknown"));
      expect(unknown.status).toBe(401);
    } finally {
      rotation.cleanup();
    }

    const missingSecret = createWorkerHarness({
      MCP_PRIVATE_TOKEN: undefined,
      MCP_PRIVATE_TOKEN_PREVIOUS: undefined,
    });
    try {
      const res = await postRpc(missingSecret, "/mcp-private", initBody(), rpcHeaders(TOKEN));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "private_mcp_not_configured" });
      expectNoRedirectOrSession(res);
      const health = await missingSecret.request("/healthz");
      expect(await health.json()).toEqual({
        ok: true,
        service: "pzz-link",
        mcp: { public: true, private: false },
      });
    } finally {
      missingSecret.cleanup();
    }
  });

  test("write gate: private writes disabled by default, enabled explicitly; public never writes", async () => {
    const disabled = createWorkerHarness({ MCP_WRITE_ENABLED: "false" });
    try {
      const status = await callTool(disabled, "/mcp-private", TOKEN, "pzz_link_status");
      expect(status).toMatchObject({ ok: true, data: { write_enabled: false, role: "reader" } });
      const blocked = await callTool(disabled, "/mcp-private", TOKEN, "add_bookmark", {
        url: "https://blocked.example/",
        title: "Blocked",
        fetch_metadata: false,
      });
      expect(blocked).toMatchObject({ ok: false, code: "write_disabled" });
      expect(itemCount(disabled.mock)).toBe(5);
    } finally {
      disabled.cleanup();
    }

    const enabled = createWorkerHarness({ MCP_WRITE_ENABLED: "true" });
    try {
      const status = await callTool(enabled, "/mcp-private", TOKEN, "pzz_link_status");
      expect(status).toMatchObject({ ok: true, data: { write_enabled: true, role: "owner" } });
      const added = await callTool(enabled, "/mcp-private", TOKEN, "add_bookmark", {
        url: "https://enabled.example/",
        title: "Enabled",
        description: "Written through repository.ts",
        tags: ["Dev/Tooling/New"],
        fetch_metadata: false,
      });
      expect(added).toMatchObject({
        ok: true,
        data: { created: true, existing: false, url: "https://enabled.example/" },
      });
      expect(itemCount(enabled.mock)).toBe(6);

      // Public endpoint stays read-only even when the private write gate is on.
      const publicTools = await listTools(enabled, "/mcp");
      expect(publicTools).toEqual([...MCP_PUBLIC_TOOL_NAMES]);
      const publicStatus = await callTool(enabled, "/mcp", undefined, "pzz_link_status");
      expect(publicStatus).toMatchObject({ ok: true, data: { write_enabled: false } });
      const publicWrite = await callTool(enabled, "/mcp", undefined, "add_bookmark", {
        url: "https://public.example/",
        title: "Nope",
        fetch_metadata: false,
      });
      expect(publicWrite).toMatchObject({ ok: false });
      expect(itemCount(enabled.mock)).toBe(6);
    } finally {
      enabled.cleanup();
    }
  });

  test("legacy wrangler.toml files are archived and not active", () => {
    const root = join(import.meta.dir, "..");
    expect(existsSync(join(root, "web", "wrangler.toml"))).toBe(false);
    expect(existsSync(join(root, "mcp", "wrangler.toml"))).toBe(false);
    expect(existsSync(join(root, "legacy", "web.wrangler.toml"))).toBe(true);
    expect(existsSync(join(root, "legacy", "mcp.wrangler.toml"))).toBe(true);
    expect(existsSync(join(root, "cloudflare.config.ts"))).toBe(true);
    expect(existsSync(join(root, "src", "index.ts"))).toBe(true);

    // Workers Builds reads packageManager from both the repo root and the
    // cloudflare/ root directory; they must stay identical.
    const rootPackage = JSON.parse(readFileSync(join(root, "..", "package.json"), "utf8")) as {
      packageManager?: string;
    };
    const cloudflarePackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      packageManager?: string;
    };
    expect(cloudflarePackage.packageManager).toBe(rootPackage.packageManager);
  });
});
