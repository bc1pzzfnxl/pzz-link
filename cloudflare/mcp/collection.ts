import { PzzLinkError } from "./errors.ts";
import type {
  Collection,
  CompactItem,
  D1Database,
  FullItem,
  ItemRecord,
  Page,
  TagRef,
  TagRow,
} from "./types.ts";
import { normalizeUrl } from "./url.ts";

const ITEM_COLUMNS = "id, title, description, url, comments, image, created_at, updated_at";
const TAG_COLUMNS = "id, title, description, color, parent, pinned, created_at, updated_at";

type Row = Record<string, unknown>;

function asString(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function asNullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

/**
 * Load the full collection snapshot from D1.
 *
 * D1 has no interactive transactions, so the three SELECTs go through one
 * `batch()` call: D1 runs a batch in a single transaction, which gives the
 * same consistent snapshot as the Bun server's read transaction. Collections
 * are small (hundreds/thousands of bookmarks) and the pure helpers below rely
 * on the full snapshot to stay in parity with `src/domain/collection.ts`.
 */
export async function loadCollection(db: D1Database): Promise<Collection> {
  const [tagResult, linkResult, itemResult] = await db.batch<Row>([
    db.prepare(`SELECT ${TAG_COLUMNS} FROM tags ORDER BY id`),
    db.prepare("SELECT item_id, tag_id FROM items_tags ORDER BY item_id, tag_id"),
    db.prepare(`SELECT ${ITEM_COLUMNS} FROM items ORDER BY id DESC`),
  ]);

  const tags = new Map<number, TagRow>();
  for (const row of tagResult?.results ?? []) {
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
  for (const link of linkResult?.results ?? []) {
    const itemId = Number(link.item_id);
    const tagId = Number(link.tag_id);
    const list = tagIdsByItem.get(itemId);
    if (list) list.push(tagId);
    else tagIdsByItem.set(itemId, [tagId]);
  }

  // Faved's API returns items newest-first (ORDER BY id DESC); keeping that order
  // makes exports, get_tag bookmarks and stats tie-breaking match the legacy MCP.
  const items: ItemRecord[] = (itemResult?.results ?? []).map((row) => {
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
