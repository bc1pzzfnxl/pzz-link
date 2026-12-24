import type { Database } from "bun:sqlite";
import type { AppConfig } from "../config.ts";
import {
  compactItem,
  descendants,
  findItemById,
  findItemByUrl,
  fullItem,
  loadCollection,
  paginate,
  resolveTagRef,
} from "./collection.ts";
import { PzzLinkError } from "./errors.ts";
import { removeItemImageDir } from "./images.ts";
import { fetchMetadata } from "./metadata.ts";
import { resolveTagsForWrite } from "./tags.ts";
import { nowSql, withTransaction } from "./time.ts";
import type { Collection, CompactItem, FullItem, ItemRecord, Page, TagRef } from "./types.ts";
import { isValidHttpUrl, normalizeUrl, urlHostname } from "./url.ts";

export const DEFAULT_USER_AGENT = "pzz-link (+https://github.com/bc1pzzfnxl/pzz-link)";

export function metadataOptions(config: AppConfig) {
  return {
    timeoutMs: config.timeoutMs,
    maxPageBytes: config.maxPageBytes,
    userAgent: `${DEFAULT_USER_AGENT} ${config.version}`,
  };
}

function assertHttpUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) {
    throw new PzzLinkError("validation", "url must start with http:// or https://");
  }
  if (!isValidHttpUrl(url)) {
    throw new PzzLinkError("validation", "url must be a valid http(s) URL");
  }
}

function insertItemRow(
  db: Database,
  values: {
    title: string;
    description: string;
    url: string;
    comments: string;
    image: string;
    created_at?: string | null;
  },
  tagIds: number[],
): number {
  return withTransaction(db, () => {
    const result = db
      .query(
        "INSERT INTO items (title, description, url, comments, image, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        values.title,
        values.description,
        values.url,
        values.comments,
        values.image,
        values.created_at ?? nowSql(),
      );
    const itemId = Number(result.lastInsertRowid);
    const insertTag = db.query("INSERT OR IGNORE INTO items_tags (item_id, tag_id) VALUES (?, ?)");
    for (const tagId of tagIds) insertTag.run(itemId, tagId);
    return itemId;
  });
}

/** Insert a bookmark (used by add_bookmark and importers). */
export function insertItem(
  db: Database,
  values: {
    title: string;
    description: string;
    url: string;
    comments: string;
    image: string;
    created_at?: string | null;
  },
  tagIds: number[],
): number {
  return insertItemRow(db, values, tagIds);
}

// ----------------------------------------------------------------- query

export type ListBookmarksInput = {
  tag?: TagRef | null;
  include_descendants?: boolean;
  domain?: string | null;
  query?: string | null;
  created_after?: string | null;
  created_before?: string | null;
  has_image?: boolean | null;
  untagged?: boolean;
  sort?: string;
  limit?: number;
  offset?: number;
};

export function filterItems(
  collection: Collection,
  options: Omit<ListBookmarksInput, "sort" | "limit" | "offset">,
): ItemRecord[] {
  let selected: Set<number> | null = null;
  if (options.tag !== null && options.tag !== undefined && options.tag !== "") {
    const tagId = resolveTagRef(collection, options.tag);
    selected =
      (options.include_descendants ?? true)
        ? descendants(collection, tagId)
        : new Set<number>([tagId]);
  }
  const needle = (options.query ?? "").toLocaleLowerCase().trim();
  const domain = (options.domain ?? "").toLocaleLowerCase().trim();
  const hasImage = options.has_image ?? null;

  return collection.items.filter((item) => {
    if (selected && !item.tags.some((tagId) => selected.has(tagId))) return false;
    if (domain) {
      const host = urlHostname(item.url);
      if (host !== domain && !host.endsWith(`.${domain}`)) return false;
    }
    if (options.untagged && item.tags.length > 0) return false;
    if (hasImage !== null && Boolean(item.image) !== hasImage) return false;
    const created = item.created_at ?? "";
    if (options.created_after && created < options.created_after) return false;
    if (options.created_before && created > options.created_before) return false;
    if (needle) {
      const haystack = [item.title, item.description, item.comments, item.url]
        .join(" ")
        .toLocaleLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    return true;
  });
}

export function sortItems(items: ItemRecord[], sort = "created_desc"): ItemRecord[] {
  const copy = [...items];
  if (sort === "created_asc") return copy.sort((a, b) => a.id - b.id);
  if (sort === "updated_desc") {
    return copy.sort((a, b) => {
      const left = a.updated_at ?? "";
      const right = b.updated_at ?? "";
      return left < right ? 1 : left > right ? -1 : 0;
    });
  }
  if (sort === "title_asc") {
    return copy.sort((a, b) => {
      const left = a.title.toLocaleLowerCase();
      const right = b.title.toLocaleLowerCase();
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }
  return copy.sort((a, b) => b.id - a.id);
}

export function listBookmarks(db: Database, input: ListBookmarksInput = {}): Page<CompactItem> {
  const collection = loadCollection(db);
  const filtered = filterItems(collection, input);
  const sorted = sortItems(filtered, input.sort ?? "created_desc");
  return paginate(
    sorted.map((item) => compactItem(item, collection.paths)),
    input.limit ?? 50,
    input.offset ?? 0,
  );
}

export type GetBookmarkInput = { id?: number | null; url?: string | null };

export function getBookmark(db: Database, input: GetBookmarkInput): FullItem {
  if ((input.id === null || input.id === undefined) && !input.url) {
    throw new PzzLinkError("validation", "Provide either id or url");
  }
  const collection = loadCollection(db);
  const item =
    input.id !== null && input.id !== undefined
      ? findItemById(collection.items, Number(input.id))
      : findItemByUrl(collection.items, input.url ?? "");
  if (!item) throw new PzzLinkError("not_found", "Bookmark not found");
  return fullItem(item, collection.paths);
}

export type SearchBookmarksInput = {
  query: string;
  tag?: TagRef | null;
  domain?: string | null;
  limit?: number;
  offset?: number;
};

export function searchBookmarks(db: Database, input: SearchBookmarksInput): Page<CompactItem> {
  const needle = input.query.toLocaleLowerCase().trim();
  if (!needle) throw new PzzLinkError("validation", "query cannot be empty");
  const collection = loadCollection(db);
  const candidates = filterItems(collection, {
    tag: input.tag ?? null,
    domain: input.domain ?? null,
  });
  const score = (item: ItemRecord): number => {
    if (item.title.toLocaleLowerCase().includes(needle)) return 3;
    if (item.description.toLocaleLowerCase().includes(needle)) return 2;
    if (item.url.toLocaleLowerCase().includes(needle)) return 1;
    return 0;
  };
  const ranked = candidates
    .map((item) => ({ item, score: score(item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.item.id - a.item.id)
    .map((entry) => entry.item);
  return paginate(
    ranked.map((item) => compactItem(item, collection.paths)),
    input.limit ?? 50,
    input.offset ?? 0,
  );
}

// ---------------------------------------------------------------- writes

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

// @lat: [[lat#Bookmarks]]
export async function addBookmark(
  db: Database,
  config: AppConfig,
  input: AddBookmarkInput,
): Promise<AddBookmarkResult> {
  const url = input.url;
  const dedupe = input.dedupe ?? "error";
  if (!/^https?:\/\//i.test(url)) {
    throw new PzzLinkError("validation", "url must start with http:// or https://");
  }
  if (!["error", "return_existing", "allow"].includes(dedupe)) {
    throw new PzzLinkError("validation", "dedupe must be error, return_existing or allow");
  }
  assertHttpUrl(url);

  const before = loadCollection(db);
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
      meta = await fetchMetadata(url, metadataOptions(config));
    } catch (error) {
      if (!(error instanceof PzzLinkError)) throw error;
      meta = {};
    }
  }

  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    // keep raw URL
  }
  const title = (input.title || meta.title || host || url).trim();
  const description = input.description ?? meta.description ?? "";
  const comments = input.comments ?? "";
  const image = meta.image ?? "";

  // Re-check inside the transaction: the metadata await above is an
  // interleaving point where a concurrent add of the same URL can insert first.
  type InsertOutcome = { kind: "created"; id: number } | { kind: "existing"; id: number };
  const outcome = withTransaction(db, (): InsertOutcome => {
    if (dedupe !== "allow") {
      const current = findItemByUrl(loadCollection(db).items, url);
      if (current) {
        if (dedupe === "error") {
          throw new PzzLinkError("duplicate", "Bookmark already exists", {
            id: current.id,
            title: current.title,
          });
        }
        return { kind: "existing", id: current.id };
      }
    }
    const tagIds = resolveTagsForWrite(db, input.tags ?? [], input.create_missing_tags ?? true);
    const id = insertItemRow(
      db,
      { title, description, url, comments, image, created_at: nowSql() },
      tagIds,
    );
    return { kind: "created", id };
  });

  if (outcome.kind === "existing") {
    return { id: outcome.id, created: false, existing: true };
  }
  return { id: outcome.id, created: true, existing: false, url };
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
  db: Database,
  config: AppConfig,
  input: UpdateBookmarkInput,
): Promise<FullItem> {
  if ((input.id === null || input.id === undefined) && !input.url) {
    throw new PzzLinkError("validation", "Provide either id or url");
  }
  const before = loadCollection(db);
  const current =
    input.id !== null && input.id !== undefined
      ? findItemById(before.items, Number(input.id))
      : findItemByUrl(before.items, input.url ?? "");
  if (!current) throw new PzzLinkError("not_found", "Bookmark not found");

  let meta: { title?: string; description?: string; image?: string } = {};
  if (input.refetch_metadata) {
    meta = await fetchMetadata(input.new_url ?? current.url, metadataOptions(config));
  }

  const replaceTags = input.tags !== undefined && input.tags !== null;

  // Re-read the row inside the transaction. `current` was loaded before the
  // optional metadata await, so another update may have changed fields that
  // this request does not explicitly override.
  const result = withTransaction(db, () => {
    const fresh = findItemById(loadCollection(db).items, current.id);
    if (!fresh) throw new PzzLinkError("not_found", "Bookmark not found");

    const finalTitle =
      input.title !== undefined && input.title !== null ? input.title : fresh.title;
    if (!finalTitle.trim()) throw new PzzLinkError("validation", "title cannot be empty");
    const finalUrl =
      input.new_url !== undefined && input.new_url !== null ? input.new_url : fresh.url;
    assertHttpUrl(finalUrl);
    const finalDescription =
      input.description !== undefined && input.description !== null
        ? input.description
        : (meta.description ?? fresh.description);
    const finalComments =
      input.comments !== undefined && input.comments !== null ? input.comments : fresh.comments;
    const finalImage =
      input.image !== undefined && input.image !== null ? input.image : (meta.image ?? fresh.image);
    if (finalImage !== "" && !isValidHttpUrl(finalImage)) {
      throw new PzzLinkError("validation", "image must be a valid http(s) URL");
    }
    const tagIds = replaceTags
      ? resolveTagsForWrite(db, input.tags ?? [], input.create_missing_tags ?? false)
      : fresh.tags;
    db.query(
      "UPDATE items SET title = ?, description = ?, url = ?, comments = ?, image = ?, updated_at = ? WHERE id = ?",
    ).run(finalTitle, finalDescription, finalUrl, finalComments, finalImage, nowSql(), fresh.id);
    if (replaceTags) {
      db.query("DELETE FROM items_tags WHERE item_id = ?").run(fresh.id);
      const insertTag = db.query(
        "INSERT OR IGNORE INTO items_tags (item_id, tag_id) VALUES (?, ?)",
      );
      for (const tagId of tagIds) insertTag.run(fresh.id, tagId);
    }
    return { id: fresh.id, image: finalImage };
  });

  if (result.image === "") removeItemImageDir(config.imageDir, result.id);

  const after = loadCollection(db);
  const updated = findItemById(after.items, current.id);
  if (!updated) throw new PzzLinkError("not_found", "Bookmark not found");
  return fullItem(updated, after.paths);
}

export type DeleteBookmarksInput = { ids: number[]; dry_run?: boolean };

export type DeleteBookmarksResult =
  | { dry_run: true; would_delete: CompactItem[]; missing: number[] }
  | { dry_run: false; deleted: number[]; missing: number[] };

export function deleteBookmarks(
  db: Database,
  config: AppConfig,
  input: DeleteBookmarksInput,
): DeleteBookmarksResult {
  if (!input.ids || input.ids.length === 0) {
    throw new PzzLinkError("validation", "ids cannot be empty");
  }
  const collection = loadCollection(db);
  const itemsById = new Map(collection.items.map((item) => [item.id, item]));
  const found = input.ids
    .map((id) => itemsById.get(Number(id)))
    .filter((item): item is ItemRecord => item !== undefined);
  const missing = input.ids.filter((id) => !itemsById.has(Number(id)));
  if (found.length === 0) {
    throw new PzzLinkError("not_found", "No matching bookmarks", { ids: input.ids });
  }
  if (input.dry_run ?? true) {
    return {
      dry_run: true,
      would_delete: found.map((item) => compactItem(item, collection.paths)),
      missing,
    };
  }

  const foundIds = found.map((item) => item.id);
  withTransaction(db, () => {
    const placeholders = foundIds.map(() => "?").join(",");
    db.query(`DELETE FROM items_tags WHERE item_id IN (${placeholders})`).run(...foundIds);
    db.query(`DELETE FROM items WHERE id IN (${placeholders})`).run(...foundIds);
  });
  for (const id of foundIds) removeItemImageDir(config.imageDir, id);
  return { dry_run: false, deleted: foundIds, missing };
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

export function tagBookmarks(db: Database, input: TagBookmarksInput): TagBookmarksResult {
  if (!input.ids || input.ids.length === 0) {
    throw new PzzLinkError("validation", "ids cannot be empty");
  }
  const provided = [input.add, input.remove, input.replace].filter(
    (value) => value !== null && value !== undefined,
  );
  if (provided.length !== 1) {
    throw new PzzLinkError("validation", "Provide exactly one of add, remove or replace");
  }
  const ids = [...new Set(input.ids.map((id) => Number(id)))];
  const collection = loadCollection(db);
  const itemsById = new Map(collection.items.map((item) => [item.id, item]));
  const unknown = input.ids.filter((id) => !itemsById.has(Number(id)));
  if (unknown.length > 0) {
    throw new PzzLinkError("not_found", "Unknown bookmark ids", { ids: unknown });
  }

  const replaceSet = new Set<number>();
  const currentUnion = new Set<number>();
  for (const id of ids) {
    for (const tagId of itemsById.get(id)?.tags ?? []) currentUnion.add(tagId);
  }

  let mode: "add" | "remove" | "replace";
  let addedIds: number[] = [];
  let removals = new Set<number>();
  if (input.replace !== null && input.replace !== undefined) {
    mode = "replace";
    addedIds = resolveTagsForWrite(db, input.replace, input.create_missing ?? false);
    for (const tagId of addedIds) replaceSet.add(tagId);
  } else if (input.add !== null && input.add !== undefined) {
    mode = "add";
    addedIds = resolveTagsForWrite(db, input.add, input.create_missing ?? false);
    for (const tagId of addedIds) replaceSet.add(tagId);
  } else {
    mode = "remove";
    addedIds = resolveTagsForWrite(db, input.remove ?? [], false);
    removals = new Set(addedIds);
  }

  withTransaction(db, () => {
    const updatedAt = nowSql();
    const clearTags = db.query("DELETE FROM items_tags WHERE item_id = ?");
    const insertTag = db.query("INSERT OR IGNORE INTO items_tags (item_id, tag_id) VALUES (?, ?)");
    const touch = db.query("UPDATE items SET updated_at = ? WHERE id = ?");
    for (const id of ids) {
      const current = itemsById.get(id)?.tags ?? [];
      let next: number[];
      if (mode === "replace") next = [...replaceSet];
      else if (mode === "add") next = [...new Set([...current, ...replaceSet])];
      else next = current.filter((tagId) => !removals.has(tagId));
      clearTags.run(id);
      for (const tagId of next) insertTag.run(id, tagId);
      touch.run(updatedAt, id);
    }
  });

  if (mode === "replace") return { updated: input.ids.length, mode };
  return { updated: input.ids.length, mode, tag_ids: addedIds };
}

/** Full tag-filtered item ids, used by tests and stats helpers. */
export function itemIdsForTag(collection: Collection, ref: TagRef): number[] {
  const tagId = resolveTagRef(collection, ref);
  const subtree = descendants(collection, tagId);
  return collection.items.filter((item) => item.tags.some((t) => subtree.has(t))).map((i) => i.id);
}

/** Normalize a URL for duplicate checks (exported for tests). */
export { normalizeUrl };
