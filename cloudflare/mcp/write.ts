import {
  addBookmarkD1,
  createTagD1,
  deleteBookmarksD1,
  deleteTagD1,
  tagBookmarksD1,
  updateBookmarkD1,
  updateTagD1,
} from "../d1/src/repository.ts";
import { findItemById, findItemByUrl, loadCollection } from "./collection.ts";
import { PzzLinkError } from "./errors.ts";
import { fetchUrlMetadata, type MetadataOptions } from "./metadata.ts";
import type { CompactItem, D1Database, FullItem, TagRef } from "./types.ts";
import { isValidHttpUrl } from "./url.ts";

/**
 * MCP write tools.
 *
 * All SQL writes live in `cloudflare/d1/src/repository.ts` (single source of
 * truth shared with the D1 track): batched transactions, `json_each()` for
 * lists above D1's 100-parameter limit, optimistic tag-creation retries and
 * Europe/Paris timestamps. This module only keeps the MCP-specific parts:
 * metadata fetching, dedupe pre-checks, import parsing and the historical
 * input/output shapes.
 */

// -------------------------------------------------------------------- tags

export type CreateTagInput = {
  title: string;
  parent?: TagRef | null;
  description?: string;
  color?: string | null;
  pinned?: boolean | null;
  create_missing_parents?: boolean;
};

export async function createTag(
  db: D1Database,
  input: CreateTagInput,
): Promise<{ id: number; title: string; path: string }> {
  return createTagD1(db, input);
}

export type UpdateTagInput = {
  tag: TagRef;
  title?: string | null;
  description?: string | null;
  color?: string | null;
  pinned?: boolean | null;
  parent?: TagRef | null;
};

export async function updateTag(
  db: D1Database,
  input: UpdateTagInput,
): Promise<{ id: number; path: string }> {
  return updateTagD1(db, input);
}

export type DeleteTagInput = { tag: TagRef; mode?: string; dry_run?: boolean };

export type DeleteTagResult = {
  dry_run: boolean;
  tags: number[];
  bookmarks: number;
  mode: string;
};

export async function deleteTag(
  db: D1Database,
  input: DeleteTagInput,
): Promise<DeleteTagResult> {
  return deleteTagD1(db, input);
}

// --------------------------------------------------------------- bookmarks

export type AddBookmarkInput = {
  url: string;
  title?: string | null;
  description?: string | null;
  comments?: string | null;
  tags?: TagRef[] | null;
  fetch_metadata?: boolean;
  dedupe?: string;
  create_missing_tags?: boolean;
};

export type AddBookmarkResult = {
  id: number | null;
  created: boolean;
  existing: boolean;
  url?: string;
};

export async function addBookmark(
  db: D1Database,
  input: AddBookmarkInput,
  metadataOptions: MetadataOptions = {},
): Promise<AddBookmarkResult> {
  const url = input.url;
  const dedupe = input.dedupe ?? "error";
  if (!/^https?:\/\//i.test(url)) {
    throw new PzzLinkError("validation", "url must start with http:// or https://");
  }
  if (!isValidHttpUrl(url)) {
    throw new PzzLinkError("validation", "url must be a valid http(s) URL");
  }
  if (!["error", "return_existing", "allow"].includes(dedupe)) {
    throw new PzzLinkError("validation", "dedupe must be error, return_existing or allow");
  }

  // Early dedupe check before any outbound metadata fetch.
  const before = await loadCollection(db);
  const existing = findItemByUrl(before.items, url);
  if (existing && dedupe === "error") {
    throw new PzzLinkError("duplicate", "Bookmark already exists", {
      id: existing.id,
      title: existing.title,
    });
  }
  if (existing && dedupe === "return_existing") {
    return { id: existing.id, created: false, existing: true };
  }

  let meta: { title?: string; description?: string; image?: string } = {};
  if ((input.fetch_metadata ?? true) && !(input.title && input.description)) {
    try {
      meta = await fetchUrlMetadata(url, metadataOptions);
    } catch (error) {
      if (!(error instanceof PzzLinkError)) throw error;
      meta = {};
    }
  }

  // `addBookmarkD1` re-checks dedupe on a fresh snapshot after the metadata
  // await and inserts the item + tag links in one atomic batch.
  return addBookmarkD1(db, {
    url,
    title: input.title || meta.title || undefined,
    description: input.description ?? meta.description ?? "",
    comments: input.comments ?? "",
    image: meta.image ?? "",
    tags: input.tags ?? [],
    dedupe,
    create_missing_tags: input.create_missing_tags ?? true,
  });
}

export type UpdateBookmarkInput = {
  id?: number | null;
  url?: string | null;
  new_url?: string | null;
  title?: string | null;
  description?: string | null;
  comments?: string | null;
  image?: string | null;
  tags?: TagRef[] | null;
  refetch_metadata?: boolean;
  create_missing_tags?: boolean;
};

export async function updateBookmark(
  db: D1Database,
  input: UpdateBookmarkInput,
  metadataOptions: MetadataOptions = {},
): Promise<FullItem> {
  if ((input.id === null || input.id === undefined) && !input.url) {
    throw new PzzLinkError("validation", "Provide either id or url");
  }
  const before = await loadCollection(db);
  const current =
    input.id !== null && input.id !== undefined
      ? findItemById(before.items, Number(input.id))
      : findItemByUrl(before.items, input.url ?? "");
  if (!current) throw new PzzLinkError("not_found", "Bookmark not found");

  let meta: { title?: string; description?: string; image?: string } = {};
  if (input.refetch_metadata) {
    meta = await fetchUrlMetadata(input.new_url ?? current.url, metadataOptions);
  }

  return updateBookmarkD1(db, {
    id: current.id,
    new_url: input.new_url ?? undefined,
    title: input.title ?? undefined,
    description: input.description ?? meta.description ?? undefined,
    comments: input.comments ?? undefined,
    image: input.image ?? meta.image ?? undefined,
    tags: input.tags ?? undefined,
    create_missing_tags: input.create_missing_tags ?? false,
  });
}

export type DeleteBookmarksInput = { ids: number[]; dry_run?: boolean };

export type DeleteBookmarksResult =
  | { dry_run: true; would_delete: CompactItem[]; missing: number[] }
  | { dry_run: false; deleted: number[]; missing: number[] };

export async function deleteBookmarks(
  db: D1Database,
  input: DeleteBookmarksInput,
): Promise<DeleteBookmarksResult> {
  return deleteBookmarksD1(db, input);
}

export type TagBookmarksInput = {
  ids: number[];
  add?: TagRef[] | null;
  remove?: TagRef[] | null;
  replace?: TagRef[] | null;
  create_missing?: boolean;
};

export type TagBookmarksResult = {
  updated: number;
  mode: "add" | "remove" | "replace";
  tag_ids?: number[];
};

export async function tagBookmarks(
  db: D1Database,
  input: TagBookmarksInput,
): Promise<TagBookmarksResult> {
  return tagBookmarksD1(db, input);
}

// ------------------------------------------------------------------ import

export type ImportInput = {
  format: string;
  content_base64?: string | null;
  path?: string | null;
  source_name?: string;
};

export type ImportResult = { imported: number; skipped: number; tags: number };

const MAX_IMPORT_BYTES = 25 * 1024 * 1024;

function decodeBase64(value: string): Uint8Array {
  const cleaned = value.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    throw new PzzLinkError("validation", "content_base64 is not valid base64");
  }
  const binary = atob(cleaned);
  if (binary.length > MAX_IMPORT_BYTES) {
    throw new PzzLinkError("validation", `Import payload is too large (max ${MAX_IMPORT_BYTES} bytes)`);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function importJson(db: D1Database, raw: Uint8Array): Promise<ImportResult> {
  let document: unknown;
  try {
    document = JSON.parse(new TextDecoder("utf-8").decode(raw));
  } catch {
    throw new PzzLinkError("validation", "Invalid JSON import file");
  }
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    throw new PzzLinkError("validation", "JSON import must be an object");
  }
  const root = document as { tags?: unknown; bookmarks?: unknown };
  const tags = Array.isArray(root.tags) ? root.tags : [];
  const bookmarks = Array.isArray(root.bookmarks) ? root.bookmarks : [];

  let createdTags = 0;
  for (const entry of tags) {
    try {
      if (typeof entry !== "object" || entry === null) continue;
      const tag = entry as { path?: unknown; title?: unknown };
      const path = String(tag.path ?? tag.title ?? "");
      if (!path) continue;
      await createTagD1(db, { title: path, create_missing_parents: true });
      createdTags += 1;
    } catch (error) {
      if (!(error instanceof PzzLinkError)) throw error;
    }
  }

  let created = 0;
  let skipped = 0;
  for (const entry of bookmarks) {
    try {
      if (typeof entry !== "object" || entry === null) {
        throw new PzzLinkError("validation", "bad entry");
      }
      const bookmark = entry as Record<string, unknown>;
      const url = String(bookmark.url ?? "");
      if (!/^https?:\/\//i.test(url)) throw new PzzLinkError("validation", "bad url");
      const title = String(bookmark.title ?? bookmark.url ?? "");
      const rawTags = Array.isArray(bookmark.tags) ? (bookmark.tags as TagRef[]) : [];
      await addBookmarkD1(db, {
        url,
        title,
        description: String(bookmark.description ?? ""),
        comments: String(bookmark.comments ?? ""),
        image: String(bookmark.image ?? ""),
        tags: rawTags,
        dedupe: "allow",
        create_missing_tags: true,
        created_at: typeof bookmark.created_at === "string" ? bookmark.created_at : undefined,
      });
      created += 1;
    } catch (error) {
      if (!(error instanceof PzzLinkError)) throw error;
      skipped += 1;
    }
  }
  return { imported: created, skipped, tags: createdTags };
}

export async function importBookmarks(
  db: D1Database,
  input: ImportInput,
): Promise<ImportResult> {
  if (!["html", "pocket_zip", "json"].includes(input.format)) {
    throw new PzzLinkError("validation", "format must be html, pocket_zip or json");
  }
  if (!input.content_base64) {
    if (input.path) {
      throw new PzzLinkError(
        "validation",
        "path imports are not supported on Workers; pass content_base64",
      );
    }
    throw new PzzLinkError("validation", "content_base64 is required");
  }
  if (input.format !== "json") {
    throw new PzzLinkError(
      "not_supported",
      "HTML and Pocket ZIP imports are not available on the Workers endpoint yet; use JSON export/import",
    );
  }
  return importJson(db, decodeBase64(input.content_base64));
}
