import type { Database } from "bun:sqlite";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AppConfig } from "../config.ts";
import { loadCollection } from "../domain/collection.ts";
import { PzzLinkError } from "../domain/errors.ts";
import { removeItemImageDir } from "../domain/images.ts";
import { exportBookmarks, importBookmarks } from "../domain/import-export.ts";
import {
  addBookmark,
  deleteBookmarks,
  getBookmark,
  listBookmarks,
  metadataOptions,
  searchBookmarks,
  tagBookmarks,
  updateBookmark,
} from "../domain/items.ts";
import { fetchMetadata } from "../domain/metadata.ts";
import { collectionStats, findDuplicates, pzzLinkStatus } from "../domain/stats.ts";
import { createTag, deleteTag, getTagQuery, listTagsQuery, updateTag } from "../domain/tags.ts";

/** Private serves all 18 tools with bearer auth; public serves read-only data tools without auth. */
export type McpAccess = "private" | "public";

export type McpContext = { db: Database; config: AppConfig; access?: McpAccess };

type ToolPayload = Record<string, unknown>;

/** Format a tool payload as both JSON text and MCP structuredContent. */
function toolResult(payload: ToolPayload) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

/**
 * Run a tool body and convert domain errors into the historical faved-mcp
 * contract: `{ok:false, code, message, details?}` as a normal tool result.
 */
function guarded<Args extends unknown[]>(
  fn: (...args: Args) => ToolPayload | Promise<ToolPayload>,
) {
  return async (...args: Args) => {
    try {
      return toolResult(await fn(...args));
    } catch (error) {
      if (error instanceof PzzLinkError) return toolResult(error.asDict());
      throw error;
    }
  };
}

function requireWrite(config: AppConfig): void {
  if (!config.writeEnabled) {
    throw new PzzLinkError(
      "write_disabled",
      "Write tools are disabled. Set PZZ_LINK_MCP_ENABLE_WRITE=true to enable them.",
    );
  }
}

const tagRef = z.union([z.string(), z.number().int()]);
const tagRefNullable = tagRef.nullable().optional();
const tagRefListNullable = z.array(tagRef).nullable().optional();

/**
 * Build a fresh MCP server for one session. Tool names, input schemas and
 * response envelopes are kept compatible with faved-mcp v0.1.2 (18 tools) so
 * existing clients and skills work unchanged. Writes go straight to SQLite.
 */
// @lat: [[lat#MCP contract]]
export function createMcpServer(ctx: McpContext): McpServer {
  const { db, config } = ctx;
  const access: McpAccess = ctx.access ?? "private";
  const publicMode = access === "public";
  const server = new McpServer(
    { name: "PZZ Link MCP", version: config.version },
    {
      instructions: publicMode
        ? "Read-only tools for PZZ Link, a public bookmark viewer backed by SQLite. Tags are hierarchical and are also called folders. Tag arguments accept an id or a path such as Tech/Python. Write tools and outbound metadata fetching are not exposed on this public endpoint."
        : "Tools for PZZ Link, a read-only bookmark viewer with an integrated MCP server backed by SQLite. Tags are hierarchical and are also called folders. Tag arguments accept an id or a path such as Tech/Python. Write tools require PZZ_LINK_MCP_ENABLE_WRITE=true; destructive tools default to dry_run=true.",
    },
  );
  const statusConfig = publicMode ? { ...config, writeEnabled: false } : config;

  server.registerTool(
    "pzz_link_status",
    {
      description: "Check the PZZ Link service: version, access mode and write capability.",
      inputSchema: {},
    },
    guarded(() => ({ ok: true, data: pzzLinkStatus(db, statusConfig) })),
  );

  server.registerTool(
    "list_bookmarks",
    {
      description:
        "List bookmarks with optional tag, domain, text and date filters. Tag accepts an id or a path.",
      inputSchema: {
        tag: tagRefNullable,
        include_descendants: z.boolean().default(true),
        domain: z.string().nullable().optional(),
        query: z.string().nullable().optional(),
        created_after: z.string().nullable().optional(),
        created_before: z.string().nullable().optional(),
        has_image: z.boolean().nullable().optional(),
        untagged: z.boolean().default(false),
        sort: z.string().default("created_desc"),
        limit: z.number().int().default(50),
        offset: z.number().int().default(0),
      },
    },
    guarded((args) => ({ ok: true, data: listBookmarks(db, args) })),
  );

  server.registerTool(
    "get_bookmark",
    {
      description: "Read one bookmark by id or URL, with its full metadata and tag paths.",
      inputSchema: {
        id: z.number().int().nullable().optional(),
        url: z.string().nullable().optional(),
      },
    },
    guarded((args) => ({ ok: true, data: getBookmark(db, args) })),
  );

  server.registerTool(
    "search_bookmarks",
    {
      description:
        "Search title, description, notes and URL. Title matches rank before description, then URL.",
      inputSchema: {
        query: z.string(),
        tag: tagRefNullable,
        domain: z.string().nullable().optional(),
        limit: z.number().int().default(50),
        offset: z.number().int().default(0),
      },
    },
    guarded((args) => ({ ok: true, data: searchBookmarks(db, args) })),
  );

  server.registerTool(
    "list_tags",
    {
      description: "List the tag tree (folders), optionally with direct and subtree item counts.",
      inputSchema: {
        format: z.string().default("tree"),
        include_counts: z.boolean().default(true),
      },
    },
    guarded((args) => ({
      ok: true,
      data: listTagsQuery(loadCollection(db), args.format, args.include_counts),
    })),
  );

  server.registerTool(
    "get_tag",
    {
      description:
        "Read one tag by id or path: ancestors, direct children and counts; optionally its bookmarks.",
      inputSchema: {
        tag: tagRef,
        include_items: z.boolean().default(false),
        limit: z.number().int().default(50),
        offset: z.number().int().default(0),
      },
    },
    guarded((args) => ({
      ok: true,
      data: getTagQuery(loadCollection(db), args.tag, args.include_items, args.limit, args.offset),
    })),
  );

  server.registerTool(
    "collection_stats",
    {
      description:
        "Summarize the collection: totals, items per top-level folder, domains, untagged, duplicates.",
      inputSchema: {},
    },
    guarded(() => ({ ok: true, data: collectionStats(db) })),
  );

  server.registerTool(
    "find_duplicates",
    {
      description:
        "Find bookmark groups sharing a normalized URL, with a suggested keeper (oldest id).",
      inputSchema: {
        scope: tagRefNullable,
        include_title_similarity: z.boolean().default(false),
      },
    },
    guarded((args) => ({ ok: true, data: findDuplicates(db, args) })),
  );

  if (!publicMode) {
    server.registerTool(
      "fetch_url_metadata",
      {
        description:
          "Preview a URL's title, description and image through the SSRF-guarded fetch pipeline without saving it.",
        inputSchema: { url: z.string() },
      },
      guarded(async (args) => ({
        ok: true,
        data: await fetchMetadata(args.url, metadataOptions(config)),
      })),
    );

    server.registerTool(
      "add_bookmark",
      {
        description: "Add a bookmark. Dedupe policy: error (default), return_existing or allow.",
        inputSchema: {
          url: z.string(),
          title: z.string().nullable().optional(),
          description: z.string().nullable().optional(),
          comments: z.string().nullable().optional(),
          tags: tagRefListNullable,
          fetch_metadata: z.boolean().default(true),
          dedupe: z.string().default("error"),
          create_missing_tags: z.boolean().default(true),
        },
      },
      guarded(async (args) => {
        requireWrite(config);
        return { ok: true, data: await addBookmark(db, config, args) };
      }),
    );

    server.registerTool(
      "update_bookmark",
      {
        description: "Update a bookmark; tags replace the existing tag set when provided.",
        inputSchema: {
          id: z.number().int().nullable().optional(),
          url: z.string().nullable().optional(),
          new_url: z.string().nullable().optional(),
          title: z.string().nullable().optional(),
          description: z.string().nullable().optional(),
          comments: z.string().nullable().optional(),
          image: z.string().nullable().optional(),
          tags: tagRefListNullable,
          refetch_metadata: z.boolean().default(false),
          create_missing_tags: z.boolean().default(false),
        },
      },
      guarded(async (args) => {
        requireWrite(config);
        return { ok: true, data: await updateBookmark(db, config, args) };
      }),
    );

    server.registerTool(
      "delete_bookmarks",
      {
        description: "Delete bookmarks by id. Dry run by default; an empty selection is refused.",
        inputSchema: {
          ids: z.array(z.number().int()),
          dry_run: z.boolean().default(true),
        },
      },
      guarded((args) => {
        requireWrite(config);
        return { ok: true, data: deleteBookmarks(db, config, args) };
      }),
    );

    server.registerTool(
      "tag_bookmarks",
      {
        description:
          "Add, remove or replace tags on several bookmarks. Exactly one of add/remove/replace.",
        inputSchema: {
          ids: z.array(z.number().int()),
          add: tagRefListNullable,
          remove: tagRefListNullable,
          replace: tagRefListNullable,
          create_missing: z.boolean().default(false),
        },
      },
      guarded((args) => {
        requireWrite(config);
        return { ok: true, data: tagBookmarks(db, args) };
      }),
    );

    server.registerTool(
      "create_tag",
      {
        description: "Create a tag (folder). A title containing slashes creates the hierarchy.",
        inputSchema: {
          title: z.string(),
          parent: tagRefNullable,
          description: z.string().default(""),
          color: z.string().nullable().optional(),
          pinned: z.boolean().nullable().optional(),
          create_missing_parents: z.boolean().default(true),
        },
      },
      guarded((args) => {
        requireWrite(config);
        return { ok: true, data: createTag(db, args) };
      }),
    );

    server.registerTool(
      "update_tag",
      {
        description: "Rename, recolor, pin or move a tag; moving also moves its subtree.",
        inputSchema: {
          tag: tagRef,
          title: z.string().nullable().optional(),
          description: z.string().nullable().optional(),
          color: z.string().nullable().optional(),
          pinned: z.boolean().nullable().optional(),
          parent: tagRefNullable,
        },
      },
      guarded((args) => {
        requireWrite(config);
        return { ok: true, data: updateTag(db, args) };
      }),
    );

    server.registerTool(
      "delete_tag",
      {
        description:
          "Delete a tag and its subtree. detach keeps bookmarks; delete_items removes them too.",
        inputSchema: {
          tag: tagRef,
          mode: z.string().default("detach"),
          dry_run: z.boolean().default(true),
        },
      },
      guarded((args) => {
        requireWrite(config);
        return {
          ok: true,
          data: deleteTag(db, args, {
            onDeleteItems: (itemIds) => {
              for (const itemId of itemIds) removeItemImageDir(config.imageDir, itemId);
            },
          }),
        };
      }),
    );

    server.registerTool(
      "import_bookmarks",
      {
        description: "Import an HTML bookmarks file, a Pocket ZIP or a canonical JSON export.",
        inputSchema: {
          format: z.string(),
          content_base64: z.string().nullable().optional(),
          path: z.string().nullable().optional(),
          source_name: z.string().default("browser"),
        },
      },
      guarded((args) => {
        requireWrite(config);
        return { ok: true, data: importBookmarks(db, config, args) };
      }),
    );
  }

  server.registerTool(
    "export_bookmarks",
    {
      description: "Export the collection as canonical JSON, CSV or Markdown grouped by folder.",
      inputSchema: {
        format: z.string().default("json"),
        scope: tagRefNullable,
        include_metadata: z.boolean().default(true),
      },
    },
    guarded((args) => ({ ok: true, data: exportBookmarks(db, args) })),
  );

  return server;
}

/** Names of the 18 tools, in registration order (used by tests and docs). */
export const MCP_TOOL_NAMES = [
  "pzz_link_status",
  "list_bookmarks",
  "get_bookmark",
  "search_bookmarks",
  "list_tags",
  "get_tag",
  "collection_stats",
  "find_duplicates",
  "fetch_url_metadata",
  "add_bookmark",
  "update_bookmark",
  "delete_bookmarks",
  "tag_bookmarks",
  "create_tag",
  "update_tag",
  "delete_tag",
  "import_bookmarks",
  "export_bookmarks",
] as const;

/** Names exposed by the public read-only MCP endpoint (no writes, no outbound fetch). */
export const MCP_PUBLIC_TOOL_NAMES = [
  "pzz_link_status",
  "list_bookmarks",
  "get_bookmark",
  "search_bookmarks",
  "list_tags",
  "get_tag",
  "collection_stats",
  "find_duplicates",
  "export_bookmarks",
] as const;
