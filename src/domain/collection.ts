import type { Database } from "bun:sqlite";
import { PzzLinkError } from "./errors.ts";
import { withTransaction } from "./time.ts";
import type {
  Collection,
  CompactItem,
  FullItem,
  ItemRecord,
  Page,
  TagRef,
  TagRow,
} from "./types.ts";
import { normalizeUrl } from "./url.ts";

const ITEM_COLUMNS = "id, title, description, url, comments, image, created_at, updated_at";
const TAG_COLUMNS = "id, title, description, color, parent, pinned, created_at, updated_at";

function asString(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function asNullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

/** Verify the opened database is a Faved database; fail with a clear message otherwise. */
export function assertBookmarkSchema(db: Database): void {
  const tables = new Set(
    db
      .query("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String((row as { name: unknown }).name)),
  );
  for (const table of ["items", "tags", "items_tags"]) {
    if (!tables.has(table)) {
      throw new Error(
        `Not a bookmark database in the Faved schema: table "${table}" is missing. Point PZZ_LINK_DB_PATH at an existing faved.db file.`,
      );
    }
  }
}

/**
 * Load the full collection snapshot. Faved collections are small (hundreds of
 * bookmarks); loading everything keeps the tag-tree, search and stats logic
 * pure and lets SQLite stay the single source of truth.
 */
// @lat: [[lat#Data ownership]]
export function loadCollection(db: Database): Collection {
  // One read transaction keeps the items, tags and links SELECTs on the same
  // snapshot so concurrent MCP writes cannot produce a torn collection.
  return withTransaction(db, () => {
    const tags = new Map<number, TagRow>();
    const tagRows = db.query(`SELECT ${TAG_COLUMNS} FROM tags ORDER BY id`).all() as Record<
      string,
      unknown
    >[];
    for (const row of tagRows) {
      const id = Number(row.id);
      tags.set(id, {
        id,
        title: asString(row.title),
        description: asString(row.description),
        color: asString(row.color) || "gray",
        parent: Number(row.parent) || 0,
        pinned: Number(row.pinned) || 0,
        created_at: asNullableString(row.created_at),
        updated_at: asNullableString(row.updated_at),
      });
    }

    const tagIdsByItem = new Map<number, number[]>();
    const links = db
      .query("SELECT item_id, tag_id FROM items_tags ORDER BY item_id, tag_id")
      .all() as Record<string, unknown>[];
    for (const link of links) {
      const itemId = Number(link.item_id);
      const list = tagIdsByItem.get(itemId);
      const tagId = Number(link.tag_id);
      if (list) list.push(tagId);
      else tagIdsByItem.set(itemId, [tagId]);
    }

    // Faved's API returns items newest-first (ORDER BY id DESC); keeping that order
    // makes exports, get_tag bookmarks and stats tie-breaking match the legacy MCP.
    const itemRows = db.query(`SELECT ${ITEM_COLUMNS} FROM items ORDER BY id DESC`).all() as Record<
      string,
      unknown
    >[];
    const items: ItemRecord[] = itemRows.map((row) => {
      const id = Number(row.id);
      return {
        id,
        title: asString(row.title),
        description: asString(row.description),
        url: asString(row.url),
        comments: asString(row.comments),
        image: asString(row.image),
        created_at: asNullableString(row.created_at),
        updated_at: asNullableString(row.updated_at),
        tags: tagIdsByItem.get(id) ?? [],
      };
    });

    // Tag paths, computed with cycle and missing-parent protection.
    const paths = new Map<number, string>();
    const visiting = new Set<number>();
    const pathOf = (id: number): string => {
      const cached = paths.get(id);
      if (cached !== undefined) return cached;
      const tag = tags.get(id);
      if (!tag) return "";
      if (visiting.has(id)) return "";
      visiting.add(id);
      const parentPath = tag.parent ? pathOf(tag.parent) : "";
      visiting.delete(id);
      const value = parentPath ? `${parentPath}/${tag.title}` : tag.title;
      paths.set(id, value);
      return value;
    };
    for (const id of tags.keys()) pathOf(id);

    const children = new Map<number, number[]>();
    for (const tag of tags.values()) {
      const siblings = children.get(tag.parent);
      if (siblings) siblings.push(tag.id);
      else children.set(tag.parent, [tag.id]);
    }
    for (const ids of children.values()) {
      ids.sort((a, b) => compareTitles(tags.get(a)?.title ?? "", tags.get(b)?.title ?? ""));
    }

    return { items, tags, paths, children };
  });
}

export function compareTitles(a: string, b: string): number {
  const left = a.toLocaleLowerCase();
  const right = b.toLocaleLowerCase();
  if (left < right) return -1;
  if (left > right) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compactItem(item: ItemRecord, paths: Map<number, string>): CompactItem {
  const tagIds = item.tags.map((tagId) => Number(tagId));
  return {
    id: Number(item.id),
    title: item.title,
    url: item.url,
    description: item.description,
    created_at: item.created_at,
    updated_at: item.updated_at,
    tag_ids: tagIds,
    tag_paths: tagIds.map((tagId) => paths.get(tagId) ?? String(tagId)),
  };
}

export function fullItem(item: ItemRecord, paths: Map<number, string>): FullItem {
  return { ...compactItem(item, paths), comments: item.comments, image: item.image };
}

/** Clamp pagination the same way the historical MCP tools did. */
export function paginate<T>(items: T[], limit: number, offset: number): Page<T> {
  const safeLimit = Math.max(1, Math.min(Math.trunc(Number(limit) || 50), 200));
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
  const page = items.slice(safeOffset, safeOffset + safeLimit);
  return {
    items: page,
    total: items.length,
    limit: safeLimit,
    offset: safeOffset,
    has_more: safeOffset + page.length < items.length,
  };
}

/** Tag ids in the subtree rooted at `root`, including `root`. */
export function descendants(collection: Collection, root: number): Set<number> {
  const found = new Set<number>();
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop() as number;
    if (found.has(current)) continue;
    found.add(current);
    for (const child of collection.children.get(current) ?? []) stack.push(child);
  }
  return found;
}

function normalizeTagPath(ref: string): string {
  return ref
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join("/")
    .toLowerCase();
}

/**
 * Resolve a tag reference (id, numeric string, full path, or unique bare title).
 * Throws `not_found` / `ambiguous` like the historical faved-mcp resolver.
 */
export function resolveTagRef(collection: Collection, ref: TagRef): number {
  const raw = String(ref).trim();
  if (typeof ref === "number" || /^\d+$/.test(raw)) {
    const id = Number(raw);
    if (!collection.tags.has(id)) {
      throw new PzzLinkError("not_found", `Tag ${id} does not exist`);
    }
    return id;
  }

  const wanted = normalizeTagPath(String(ref));
  for (const [tagId, path] of collection.paths) {
    if (path.toLowerCase() === wanted) return tagId;
  }
  if (!wanted.includes("/")) {
    const matches = [...collection.tags.values()].filter(
      (tag) => tag.title.toLowerCase() === wanted,
    );
    if (matches.length === 1) return (matches[0] as TagRow).id;
    if (matches.length > 1) {
      throw new PzzLinkError("ambiguous", `Several tags are named '${ref}'; use a full path`);
    }
  }
  throw new PzzLinkError("not_found", `Tag path '${ref}' does not exist`);
}

/** Find an item by normalized URL (used for dedupe and get-by-url). */
export function findItemByUrl(items: ItemRecord[], url: string): ItemRecord | undefined {
  const needle = normalizeUrl(url);
  return items.find((item) => normalizeUrl(item.url) === needle);
}

export function findItemById(items: ItemRecord[], id: number): ItemRecord | undefined {
  return items.find((item) => item.id === id);
}
