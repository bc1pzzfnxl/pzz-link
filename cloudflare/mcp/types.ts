/**
 * Types shared by the Workers MCP module.
 *
 * D1 bindings are re-exported from `cloudflare/d1/src/d1-types.ts` so the MCP
 * handlers and the shared D1 repository (`repository.ts`) speak the same
 * binding type. The types are structural, so this module still runs unchanged
 * on Cloudflare Workers (real D1) and under Bun (test mock) without depending
 * on `@cloudflare/workers-types`.
 */
import type { D1Database } from "../d1/src/d1-types.ts";

export type { D1Database, D1PreparedStatement, D1Result } from "../d1/src/d1-types.ts";

/**
 * Bindings and variables consumed by the MCP routes. Secrets are only ever
 * read from the Worker environment; they are never logged or returned.
 */
export type McpEnv = {
  /** D1 binding holding the pzz-link schema (items, tags, items_tags). */
  DB: D1Database;
  /** Current private bearer token (Worker secret). Missing => private MCP fails closed. */
  MCP_PRIVATE_TOKEN?: string;
  /** Optional previous bearer token kept during rotation (Worker secret). */
  MCP_PRIVATE_TOKEN_PREVIOUS?: string;
  /** Write gate for the private endpoint. Only "true"/"1"/"yes"/"on" enable writes. */
  MCP_WRITE_ENABLED?: string;
  /** Public /mcp switch. Defaults to enabled; "false"/"0"/"no"/"off" disables it. */
  MCP_PUBLIC_ENABLED?: string;
  /** POST response encoding: "json" (default) or "sse" (text/event-stream, for legacy raw scripts). */
  MCP_RESPONSE_MODE?: string;
  /** Reported by pzz_link_status; defaults to the Worker version constant. */
  MCP_VERSION?: string;
  /** Reported by pzz_link_status as base_url; defaults to the request origin. */
  MCP_SITE_URL?: string;
};

/** Private serves all 18 tools with bearer auth; public serves 9 read-only tools without auth. */
export type McpAccess = "private" | "public";

export type TagRef = string | number;

export type TagRow = {
  id: number;
  title: string;
  description: string;
  color: string;
  parent: number;
  pinned: number;
  created_at: string | null;
  updated_at: string | null;
};

export type ItemRow = {
  id: number;
  title: string;
  description: string;
  url: string;
  comments: string;
  image: string;
  created_at: string | null;
  updated_at: string | null;
};

export type ItemRecord = ItemRow & { tags: number[] };

export type Collection = {
  items: ItemRecord[];
  tags: Map<number, TagRow>;
  /** tag id -> full path (`Dev/Databases`). */
  paths: Map<number, string>;
  /** parent id (0 for roots) -> child ids sorted by title. */
  children: Map<number, number[]>;
};

export type CompactItem = {
  id: number;
  title: string;
  url: string;
  description: string;
  created_at: string | null;
  updated_at: string | null;
  tag_ids: number[];
  tag_paths: string[];
};

export type FullItem = CompactItem & {
  comments: string;
  image: string;
};

export type Page<T> = {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
};

export type ToolPayload = Record<string, unknown>;
