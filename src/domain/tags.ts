import type { Database } from "bun:sqlite";
import { compactItem, descendants, loadCollection, paginate, resolveTagRef } from "./collection.ts";
import { PzzLinkError } from "./errors.ts";
import { nowSql, TAG_COLORS, withTransaction } from "./time.ts";
import type { Collection, TagRef, TagRow } from "./types.ts";

const _TAG_COLUMNS = "id, title, description, color, parent, pinned, created_at, updated_at";

function validateColor(color: string): void {
  if (!(TAG_COLORS as readonly string[]).includes(color)) {
    throw new PzzLinkError("validation", `color must be one of ${TAG_COLORS.join(", ")}`);
  }
}

/**
 * Resolve a tag reference for a write operation. When `createMissing` is true
 * and a non-numeric path/name does not exist, create it (and missing ancestors)
 * the same way Faved's `create:<path>` tag resolution does.
 */
export function resolveTagForWrite(db: Database, ref: TagRef, createMissing = false): number {
  const collection = loadCollection(db);
  try {
    return resolveTagRef(collection, ref);
  } catch (error) {
    if (
      error instanceof PzzLinkError &&
      error.code === "not_found" &&
      createMissing &&
      typeof ref === "string" &&
      !/^\d+$/.test(ref.trim())
    ) {
      const created = createTagPathInDb(db, ref, "");
      return resolveTagRef(loadCollection(db), created);
    }
    throw error;
  }
}

export function resolveTagsForWrite(
  db: Database,
  refs: TagRef[] | null | undefined,
  createMissing = false,
): number[] {
  const out: number[] = [];
  for (const ref of refs ?? []) {
    const id = resolveTagForWrite(db, ref, createMissing);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Create the path from an explicit list of segment titles, matching existing
 * siblings case-insensitively and creating only missing ones. Used where a
 * segment may legitimately contain a slash (import folder names).
 */
export function createTagFromSegments(db: Database, segments: string[], description = ""): number {
  const cleaned = segments.map((segment) => segment.trim()).filter((segment) => segment.length > 0);
  if (cleaned.length === 0) {
    throw new PzzLinkError("validation", "Tag title cannot be empty");
  }
  return withTransaction(db, () => {
    let parentId = 0;
    for (const segment of cleaned) {
      parentId = getOrCreateChildTagId(db, parentId, segment, description);
    }
    return parentId;
  });
}

/** Find an existing child tag by case-insensitive title, or create it. */
export function getOrCreateChildTagId(
  db: Database,
  parentId: number,
  title: string,
  description = "",
): number {
  const existing = db
    .query("SELECT id FROM tags WHERE parent = ? AND title = ? COLLATE NOCASE LIMIT 1")
    .get(parentId, title) as { id: number } | null;
  if (existing) return Number(existing.id);
  const result = db
    .query(
      "INSERT INTO tags (title, description, color, parent, pinned, created_at) VALUES (?, ?, 'gray', ?, 0, ?)",
    )
    .run(title, description, parentId, nowSql());
  return Number(result.lastInsertRowid);
}

/**
 * Create every missing segment of a slash-separated tag path (case-insensitive
 * match on title within the same parent) and return the leaf tag id.
 */
export function createTagPathInDb(db: Database, rawPath: string, description = ""): number {
  const segments = rawPath
    .replaceAll("\\/", "\u0000")
    .split("/")
    .map((part) => part.replaceAll("\u0000", "/").trim())
    .filter((part) => part.length > 0);
  return createTagFromSegments(db, segments, description);
}

export type CreateTagInput = {
  title: string;
  parent?: TagRef | null;
  description?: string;
  color?: string | null;
  pinned?: boolean | null;
  create_missing_parents?: boolean;
};

// @lat: [[lat#Tags]]
export function createTag(
  db: Database,
  input: CreateTagInput,
): { id: number; title: string; path: string } {
  const name = input.title.trim();
  if (!name) throw new PzzLinkError("validation", "title cannot be empty");
  const color = input.color || null;
  if (color) validateColor(color);

  let fullPath = name;
  if (input.parent) {
    const parentId = resolveTagForWrite(db, input.parent, input.create_missing_parents ?? true);
    const parentPath = loadCollection(db).paths.get(parentId);
    if (!parentPath) {
      throw new PzzLinkError("not_found", `Parent '${input.parent}' cannot be resolved`);
    }
    fullPath = `${parentPath}/${name}`;
  }

  const tagId = withTransaction(db, () => {
    const id = createTagPathInDb(db, fullPath, "");
    const current = db.query("SELECT description FROM tags WHERE id = ?").get(id) as {
      description: string;
    } | null;
    if (input.description && current && !current.description) {
      db.query("UPDATE tags SET description = ?, updated_at = ? WHERE id = ?").run(
        input.description,
        nowSql(),
        id,
      );
    }
    if (color) {
      db.query("UPDATE tags SET color = ?, updated_at = ? WHERE id = ?").run(color, nowSql(), id);
    }
    if (input.pinned !== null && input.pinned !== undefined) {
      db.query("UPDATE tags SET pinned = ?, updated_at = ? WHERE id = ?").run(
        input.pinned ? 1 : 0,
        nowSql(),
        id,
      );
    }
    return id;
  });

  const collection = loadCollection(db);
  const tag = collection.tags.get(tagId);
  return { id: tagId, title: tag?.title ?? name, path: collection.paths.get(tagId) ?? "" };
}

export type UpdateTagInput = {
  tag: TagRef;
  title?: string | null;
  description?: string | null;
  color?: string | null;
  pinned?: boolean | null;
  parent?: TagRef | null;
};

export function updateTag(db: Database, input: UpdateTagInput): { id: number; path: string } {
  const collection = loadCollection(db);
  const tagId = resolveTagRef(collection, input.tag);
  const current = collection.tags.get(tagId) as TagRow;

  const title = (input.title ?? current.title).trim();
  if (!title) throw new PzzLinkError("validation", "title cannot be empty");
  const description = (input.description ?? current.description).trim();
  const color = input.color || null;
  if (color) validateColor(color);
  const pinned =
    input.pinned !== null && input.pinned !== undefined ? input.pinned : Boolean(current.pinned);
  // Mirrors faved-mcp: a falsy parent (null/undefined/0/"") leaves the parent unchanged.
  const parentId = input.parent ? resolveTagForWrite(db, input.parent, false) : current.parent;

  if (parentId === tagId) {
    throw new PzzLinkError("validation", "Tag cannot be the same as parent");
  }
  if (parentId !== 0 && descendants(collection, tagId).has(parentId)) {
    throw new PzzLinkError("validation", "Cannot move a tag under one of its descendants");
  }

  try {
    withTransaction(db, () => {
      db.query(
        "UPDATE tags SET title = ?, description = ?, parent = ?, color = ?, pinned = ?, updated_at = ? WHERE id = ?",
      ).run(title, description, parentId, color ?? current.color, pinned ? 1 : 0, nowSql(), tagId);
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
      throw new PzzLinkError("conflict", `A tag named '${title}' already exists under this parent`);
    }
    throw error;
  }

  return { id: tagId, path: loadCollection(db).paths.get(tagId) ?? "" };
}

export type DeleteTagInput = { tag: TagRef; mode?: string; dry_run?: boolean };

export type DeleteTagResult = {
  dry_run: boolean;
  tags: number[];
  bookmarks: number;
  mode: string;
};

export function deleteTag(
  db: Database,
  input: DeleteTagInput,
  options: { onDeleteItems?: (itemIds: number[]) => void } = {},
): DeleteTagResult {
  const mode = input.mode ?? "detach";
  if (mode !== "detach" && mode !== "delete_items") {
    throw new PzzLinkError("validation", "mode must be detach or delete_items");
  }
  const collection = loadCollection(db);
  const tagId = resolveTagRef(collection, input.tag);
  const subtree = descendants(collection, tagId);
  const sortedTags = [...subtree].sort((a, b) => a - b);
  const affected = collection.items
    .filter((item) => item.tags.some((t) => subtree.has(t)))
    .map((item) => item.id);

  if (input.dry_run ?? true) {
    return { dry_run: true, tags: sortedTags, bookmarks: affected.length, mode };
  }

  withTransaction(db, () => {
    const placeholders = sortedTags.map(() => "?").join(",");
    db.query(`DELETE FROM items_tags WHERE tag_id IN (${placeholders})`).run(...sortedTags);
    if (mode === "delete_items" && affected.length > 0) {
      const itemPlaceholders = affected.map(() => "?").join(",");
      db.query(`DELETE FROM items_tags WHERE item_id IN (${itemPlaceholders})`).run(...affected);
      db.query(`DELETE FROM items WHERE id IN (${itemPlaceholders})`).run(...affected);
    }
    db.query(`DELETE FROM tags WHERE id IN (${placeholders})`).run(...sortedTags);
  });

  if (mode === "delete_items" && affected.length > 0) options.onDeleteItems?.(affected);
  return { dry_run: false, tags: sortedTags, bookmarks: affected.length, mode };
}

export type TagNode = {
  id: number;
  title: string;
  path: string;
  description: string;
  color: string;
  pinned: boolean;
  parent_id: number;
  item_count: number | null;
  subtree_count: number | null;
  children: TagNode[];
};

export function listTagsQuery(
  collection: Collection,
  format = "tree",
  includeCounts = true,
): { tags: TagNode[] | Omit<TagNode, "children">[]; total: number } {
  const counts = new Map<number, number>();
  for (const item of collection.items) {
    for (const tagId of item.tags) counts.set(tagId, (counts.get(tagId) ?? 0) + 1);
  }

  const node = (tagId: number): TagNode => {
    const tag = collection.tags.get(tagId) as TagRow;
    const children = (collection.children.get(tagId) ?? []).map((child) => node(child));
    const direct = counts.get(tagId) ?? 0;
    const total = direct + children.reduce((sum, child) => sum + (child.subtree_count ?? 0), 0);
    return {
      id: tagId,
      title: tag.title,
      path: collection.paths.get(tagId) ?? "",
      description: tag.description,
      color: tag.color || "gray",
      pinned: Boolean(tag.pinned),
      parent_id: tag.parent,
      item_count: includeCounts ? direct : null,
      subtree_count: includeCounts ? total : null,
      children,
    };
  };

  const roots = (collection.children.get(0) ?? []).map((tagId) => node(tagId));
  if (format !== "flat") return { tags: roots, total: collection.tags.size };

  const flat: Omit<TagNode, "children">[] = [];
  const walk = (nodes: TagNode[]): void => {
    for (const entry of nodes) {
      const { children, ...rest } = entry;
      flat.push(rest);
      walk(children);
    }
  };
  walk(roots);
  return { tags: flat, total: collection.tags.size };
}

export type GetTagResult = {
  id: number;
  title: string;
  path: string;
  description: string;
  color: string;
  pinned: boolean;
  ancestors: { id: number; title: string; path: string }[];
  children: { id: number; title: string; path: string }[];
  bookmarks?: ReturnType<typeof paginate>;
};

export function getTagQuery(
  collection: Collection,
  tag: TagRef,
  includeItems = false,
  limit = 50,
  offset = 0,
): GetTagResult {
  const tagId = resolveTagRef(collection, tag);
  const row = collection.tags.get(tagId) as TagRow;
  const children = (collection.children.get(tagId) ?? []).map((childId) => ({
    id: childId,
    title: collection.tags.get(childId)?.title ?? "",
    path: collection.paths.get(childId) ?? "",
  }));

  const ancestors: { id: number; title: string; path: string }[] = [];
  const seen = new Set<number>([tagId]);
  let parentId = row.parent;
  while (parentId && collection.tags.has(parentId) && !seen.has(parentId)) {
    seen.add(parentId);
    ancestors.push({
      id: parentId,
      title: collection.tags.get(parentId)?.title ?? "",
      path: collection.paths.get(parentId) ?? "",
    });
    parentId = collection.tags.get(parentId)?.parent ?? 0;
  }
  ancestors.reverse();

  const result: GetTagResult = {
    id: tagId,
    title: row.title,
    path: collection.paths.get(tagId) ?? "",
    description: row.description,
    color: row.color || "gray",
    pinned: Boolean(row.pinned),
    ancestors,
    children,
  };

  if (includeItems) {
    const subtree = descendants(collection, tagId);
    const selected = collection.items.filter((item) => item.tags.some((t) => subtree.has(t)));
    result.bookmarks = paginate(
      selected.map((item) => compactItem(item, collection.paths)),
      limit,
      offset,
    );
  }
  return result;
}
