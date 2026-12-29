import { loadCollection } from "./collection.ts";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PzzLinkError } from "./errors.ts";
import type { MetadataOptions } from "./metadata.ts";
import { fetchUrlMetadata } from "./metadata.ts";
import {
  collectionStats,
  exportBookmarks,
  findDuplicates,
  getBookmark,
  getTagQuery,
  listBookmarks,
  listTagsQuery,
  pzzLinkStatus,
  searchBookmarks,
} from "./read.ts";
import type { D1Database, McpAccess, ToolPayload } from "./types.ts";
import {
  addBookmark,
  createTag,
  deleteBookmarks,
  deleteTag,
  importBookmarks,
  tagBookmarks,
  updateBookmark,
  updateTag,
} from "./write.ts";

export type PzzMcpContext = {
  db: D1Database;
  access: McpAccess;
  writeEnabled: boolean;
  version: string;
  siteUrl: string;
  metadata?: MetadataOptions;
};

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
 * Unexpected errors are logged and returned as a generic envelope so D1/SQL
 * details never reach MCP clients.
 */
function guarded<Args extends unknown[]>(
  fn: (...args: Args) => ToolPayload | Promise<ToolPayload>,
) {
  return async (...args: Args) => {
    try {
      return toolResult(await fn(...args));
    } catch (error) {
      if (error instanceof PzzLinkError) return toolResult(error.asDict());
      console.error(
        "pzz-link MCP internal error:",
        error instanceof Error ? error.message : String(error),
      );
      return toolResult({ ok: false, code: "internal", message: "Internal error" });
    }
  };
}

function requireWrite(ctx: PzzMcpContext): void {
  if (!ctx.writeEnabled) {
    throw new PzzLinkError(
      "write_disabled",
      "Write tools are disabled. Set MCP_WRITE_ENABLED=true on the Worker to enable them.",
    );
  }
}

const tagRef = z.union([z.string(), z.number().int()]);
const tagRefNullable = tagRef.nullable().optional();
const tagRefListNullable = z.array(tagRef).nullable().optional();

/**
 * Build a fresh MCP server for one stateless request. Tool names, input
 * schemas and response envelopes are kept compatible with the Bun server
 * (18 private tools, 9 public read tools). Writes are gated by
 * `MCP_WRITE_ENABLED` and default to dry-run where applicable.
 */
export function createPzzMcpServer(ctx: PzzMcpContext): McpServer {
  const { db } = ctx;
  const publicMode = ctx.access === "public";
  const writeEnabled = publicMode ? false : ctx.writeEnabled;
  const metadataOptions: MetadataOptions = ctx.metadata ?? {
    timeoutMs: 10_000,
    maxPageBytes: 2 * 1024 * 1024,
    userAgent: `pzz-link (+https://github.com/bc1pzzfnxl/pzz-link) ${ctx.version}`,
  };

  const server = new McpServer(
    { name: "pzz-link MCP", version: ctx.version },
    {
      instructions: publicMode
        ? "Read-only tools for pzz-link, a public bookmark viewer backed by SQLite. Tags are hierarchical and are also called folders. Tag arguments accept an id or a path such as Tech/Python. Write tools and outbound metadata fetching are not exposed on this public endpoint."
        : "Tools for pzz-link, a read-only bookmark viewer with an integrated MCP server backed by SQLite. Tags are hierarchical and are also called folders. Tag arguments accept an id or a path such as Tech/Python. Write tools require MCP_WRITE_ENABLED=true; destructive tools default to dry_run=true.",
    },
  );

  server.registerTool(
    "pzz_link_status",
    {
      description: "Check the pzz-link service: version, access mode and write capability.",
      inputSchema: {},
    },
    guarded(async () => ({
      ok: true,
      data: await pzzLinkStatus(db, {
        version: ctx.version,
        siteUrl: ctx.siteUrl,
        writeEnabled,
      }),
    })),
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
    guarded(async (args) => ({ ok: true, data: await listBookmarks(db, args) })),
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
    guarded(async (args) => ({ ok: true, data: await getBookmark(db, args) })),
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
    guarded(async (args) => ({ ok: true, data: await searchBookmarks(db, args) })),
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
    guarded(async (args) => ({
      ok: true,
      data: listTagsQuery(await loadCollection(db), args.format, args.include_counts),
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
    guarded(async (args) => ({
      ok: true,
      data: getTagQuery(
        await loadCollection(db),
        args.tag,
        args.include_items,
        args.limit,
        args.offset,
      ),
    })),
  );

  server.registerTool(
    "collection_stats",
    {
      description:
        "Summarize the collection: totals, items per top-level folder, domains, untagged, duplicates.",
      inputSchema: {},
    },
    guarded(async () => ({ ok: true, data: await collectionStats(db) })),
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
    guarded(async (args) => ({ ok: true, data: await findDuplicates(db, args) })),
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
        data: await fetchUrlMetadata(args.url, metadataOptions),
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
        requireWrite(ctx);
        return { ok: true, data: await addBookmark(db, args, metadataOptions) };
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
        requireWrite(ctx);
        return { ok: true, data: await updateBookmark(db, args, metadataOptions) };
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
      guarded(async (args) => {
        requireWrite(ctx);
        return { ok: true, data: await deleteBookmarks(db, args) };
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
      guarded(async (args) => {
        requireWrite(ctx);
        return { ok: true, data: await tagBookmarks(db, args) };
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
      guarded(async (args) => {
        requireWrite(ctx);
        return { ok: true, data: await createTag(db, args) };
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
      guarded(async (args) => {
        requireWrite(ctx);
        return { ok: true, data: await updateTag(db, args) };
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
      guarded(async (args) => {
        requireWrite(ctx);
        return { ok: true, data: await deleteTag(db, args) };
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
      guarded(async (args) => {
        requireWrite(ctx);
        return { ok: true, data: await importBookmarks(db, args) };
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
    guarded(async (args) => ({ ok: true, data: await exportBookmarks(db, args) })),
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
