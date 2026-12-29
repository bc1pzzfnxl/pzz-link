import {
  compactItem,
  compareTitles,
  descendants,
  findItemById,
  findItemByUrl,
  fullItem,
  resolveTagRef,
} from "../../../src/domain/collection.ts";
import { PzzLinkError } from "../../../src/domain/errors.ts";
import { TAG_COLORS } from "../../../src/domain/time.ts";
import type {
  Collection,
  CompactItem,
  FullItem,
  ItemRecord,
  ItemRow,
  TagRef,
  TagRow,
} from "../../../src/domain/types.ts";
import { isValidHttpUrl } from "../../../src/domain/url.ts";
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
} from "./d1-types.ts";
import { nowSqlParis } from "./time.ts";

const ITEM_COLUMNS = "id, title, description, url, comments, image, created_at, updated_at";
const TAG_COLUMNS = "id, title, description, color, parent, pinned, created_at, updated_at";

export type D1RepositoryOptions = {
  /** Injectable clock; defaults to Europe/Paris wall-clock like the Bun app. */
  now?: () => string;
  /** Attempts for optimistic tag-creation retries on UNIQUE conflicts. */
  maxAttempts?: number;
};

type ResolvedOptions = { now: () => string; maxAttempts: number };

function resolveOptions(options: D1RepositoryOptions = {}): ResolvedOptions {
  return {
    now: options.now ?? (() => nowSqlParis()),
    maxAttempts: Math.max(1, options.maxAttempts ?? 3),
  };
}

function asString(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function asNullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isUniqueConstraintError(error: unknown): boolean {
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE/i.test(errorMessage(error));
}

async function retryOnUnique<T>(fn: () => Promise<T>, maxAttempts: number): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isUniqueConstraintError(error) || attempt === maxAttempts) throw error;
    }
  }
  throw lastError;
}

// ------------------------------------------------------------------ reads

export type CollectionSnapshot = {
  collection: Collection;
  /** Highest AUTOINCREMENT sequence for tags (never reuse deleted ids). */
  tagSeq: number;
};

/**
 * Load the full collection in ONE D1 batch (4 SELECTs, one transaction
 * snapshot, one query against the Free-plan per-invocation budget).
 */
export async function loadCollectionSnapshotD1(db: D1Database): Promise<CollectionSnapshot> {
  const [tagResult, linkResult, itemResult, seqResult] = await db.batch([
    db.prepare(`SELECT ${TAG_COLUMNS} FROM tags ORDER BY id`),
    db.prepare("SELECT item_id, tag_id FROM items_tags ORDER BY item_id, tag_id"),
    db.prepare(`SELECT ${ITEM_COLUMNS} FROM items ORDER BY id DESC`),
    db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'tags'"),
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

  // Same derived tag paths as src/domain/collection.ts (cycle/missing-parent safe).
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

  const maxTagId = tags.size > 0 ? Math.max(...tags.keys()) : 0;
  const tagSeq = Math.max(Number(seqResult?.results?.[0]?.seq ?? 0) || 0, maxTagId);

  return { collection: { items, tags, paths, children }, tagSeq };
}

export async function loadCollectionD1(db: D1Database): Promise<Collection> {
  return (await loadCollectionSnapshotD1(db)).collection;
}

// ------------------------------------------------------------ tag planning

type WorkingTags = {
  tags: Map<number, TagRow>;
  paths: Map<number, string>;
  nextId: number;
  newTags: TagRow[];
};

function createWorkingTags(snapshot: CollectionSnapshot): WorkingTags {
  const tags = new Map<number, TagRow>();
  for (const [id, tag] of snapshot.collection.tags) tags.set(id, { ...tag });
  return {
    tags,
    paths: new Map(snapshot.collection.paths),
    nextId: snapshot.tagSeq + 1,
    newTags: [],
  };
}

function normalizeTagPath(ref: string): string {
  return ref
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join("/")
    .toLowerCase();
}

/** SQLite NOCASE only folds ASCII A-Z; mirror that for child lookups. */
function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (char) => char.toLowerCase());
}

function splitTagPath(rawPath: string): string[] {
  return rawPath
    .replaceAll("\\/", "\u0000")
    .split("/")
    .map((part) => part.replaceAll("\u0000", "/").trim())
    .filter((part) => part.length > 0);
}

function resolveExistingTagRef(work: WorkingTags, ref: TagRef): number | null {
  const raw = String(ref).trim();
  if (typeof ref === "number" || /^\d+$/.test(raw)) {
    const id = Number(raw);
    return work.tags.has(id) ? id : null;
  }
  const wanted = normalizeTagPath(String(ref));
  for (const [tagId, path] of work.paths) {
    if (path.toLowerCase() === wanted) return tagId;
  }
  if (!wanted.includes("/")) {
    const matches = [...work.tags.values()].filter((tag) => tag.title.toLowerCase() === wanted);
    if (matches.length === 1) return (matches[0] as TagRow).id;
    if (matches.length > 1) {
      throw new PzzLinkError("ambiguous", `Several tags are named '${ref}'; use a full path`);
    }
  }
  return null;
}

function getOrCreateChildPlan(
  work: WorkingTags,
  parentId: number,
  title: string,
  description: string,
  now: () => string,
): number {
  const wanted = asciiLower(title);
  for (const tag of work.tags.values()) {
    if (tag.parent === parentId && asciiLower(tag.title) === wanted) return tag.id;
  }
  const id = work.nextId;
  work.nextId += 1;
  const parentPath = parentId ? (work.paths.get(parentId) ?? "") : "";
  const row: TagRow = {
    id,
    title,
    description,
    color: "gray",
    parent: parentId,
    pinned: 0,
    created_at: now(),
    updated_at: null,
  };
  work.tags.set(id, row);
  work.paths.set(id, parentPath ? `${parentPath}/${title}` : title);
  work.newTags.push(row);
  return id;
}

function ensureTagPathPlan(
  work: WorkingTags,
  rawPath: string,
  description: string,
  now: () => string,
): number {
  const segments = splitTagPath(rawPath);
  if (segments.length === 0) {
    throw new PzzLinkError("validation", "Tag title cannot be empty");
  }
  let parentId = 0;
  for (const segment of segments) {
    parentId = getOrCreateChildPlan(work, parentId, segment, description, now);
  }
  return parentId;
}

function resolveTagForWritePlan(
  work: WorkingTags,
  ref: TagRef,
  createMissing: boolean,
  now: () => string,
): number {
  const raw = String(ref).trim();
  if (typeof ref === "number" || /^\d+$/.test(raw)) {
    const id = Number(raw);
    if (!work.tags.has(id)) throw new PzzLinkError("not_found", `Tag ${id} does not exist`);
    return id;
  }
  const existing = resolveExistingTagRef(work, ref);
  if (existing !== null) return existing;
  if (createMissing) return ensureTagPathPlan(work, String(ref), "", now);
  throw new PzzLinkError("not_found", `Tag path '${ref}' does not exist`);
}

function resolveTagsForWritePlan(
  snapshot: CollectionSnapshot,
  refs: TagRef[] | null | undefined,
  createMissing: boolean,
  now: () => string,
): { work: WorkingTags; tagIds: number[] } {
  const work = createWorkingTags(snapshot);
  const tagIds: number[] = [];
  for (const ref of refs ?? []) {
    const id = resolveTagForWritePlan(work, ref, createMissing, now);
    if (!tagIds.includes(id)) tagIds.push(id);
  }
  return { work, tagIds };
}

// -------------------------------------------------------------- statements

function newTagStatements(db: D1Database, tags: TagRow[]): D1PreparedStatement[] {
  return tags.map((tag) =>
    db
      .prepare(
        "INSERT INTO tags (id, title, description, color, parent, pinned, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(tag.id, tag.title, tag.description, tag.color, tag.parent, tag.pinned, tag.created_at),
  );
}

type ItemValues = {
  title: string;
  description: string;
  url: string;
  comments: string;
  image: string;
  created_at?: string | null;
};

function itemInsertStatement(db: D1Database, values: ItemValues, now: () => string): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO items (title, description, url, comments, image, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      values.title,
      values.description,
      values.url,
      values.comments,
      values.image,
      values.created_at ?? now(),
    );
}

/**
 * Link tags to the item inserted earlier in the same batch.
 *
 * Do NOT use last_insert_rowid() here: inside an INSERT ... SELECT it can
 * resolve to the rowid being assigned to items_tags itself. The batch runs in
 * one transaction and items are always AUTOINCREMENT, so MAX(items.id) is the
 * item just inserted.
 */
function linksForLastInsertStatement(db: D1Database, tagIds: number[]): D1PreparedStatement {
  return db
    .prepare(
      "INSERT OR IGNORE INTO items_tags (item_id, tag_id) SELECT (SELECT MAX(id) FROM items), value FROM json_each(?)",
    )
    .bind(JSON.stringify(tagIds));
}

function linksForItemStatement(db: D1Database, itemId: number, tagIds: number[]): D1PreparedStatement {
  return db
    .prepare(
      "INSERT OR IGNORE INTO items_tags (item_id, tag_id) SELECT ?, value FROM json_each(?)",
    )
    .bind(itemId, JSON.stringify(tagIds));
}

async function executeBatch(
  db: D1Database,
  statements: D1PreparedStatement[],
): Promise<D1Result[]> {
  if (statements.length === 0) return [];
  return db.batch(statements);
}

function assertHttpUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) {
    throw new PzzLinkError("validation", "url must start with http:// or https://");
  }
  if (!isValidHttpUrl(url)) {
    throw new PzzLinkError("validation", "url must be a valid http(s) URL");
  }
}

// ---------------------------------------------------------------- writes

export async function insertItemD1(
  db: D1Database,
  values: ItemValues,
  tagIds: number[],
  options: D1RepositoryOptions = {},
): Promise<number> {
  const { now } = resolveOptions(options);
  const statements = [itemInsertStatement(db, values, now)];
  if (tagIds.length > 0) statements.push(linksForLastInsertStatement(db, tagIds));
  const results = await executeBatch(db, statements);
  return Number(results[0]?.meta.last_row_id ?? 0);
}

export type AddBookmarkD1Input = {
  url: string;
  title?: string | null;
  description?: string | null;
  comments?: string | null;
  image?: string | null;
  tags?: TagRef[] | null;
  dedupe?: string;
  create_missing_tags?: boolean;
  created_at?: string | null;
};

export type AddBookmarkD1Result = {
  id: number | null;
  created: boolean;
  existing: boolean;
  url?: string;
};

/**
 * Port of addBookmark's transactional part. Metadata fetching stays in the
 * Worker/API layer: pass the resolved title/description/image in.
 */
export async function addBookmarkD1(
  db: D1Database,
  input: AddBookmarkD1Input,
  options: D1RepositoryOptions = {},
): Promise<AddBookmarkD1Result> {
  const { now, maxAttempts } = resolveOptions(options);
  const url = input.url;
  const dedupe = input.dedupe ?? "error";
  if (!/^https?:\/\//i.test(url)) {
    throw new PzzLinkError("validation", "url must start with http:// or https://");
  }
  if (!["error", "return_existing", "allow"].includes(dedupe)) {
    throw new PzzLinkError("validation", "dedupe must be error, return_existing or allow");
  }
  assertHttpUrl(url);

  return retryOnUnique(async () => {
    const snapshot = await loadCollectionSnapshotD1(db);
    const existing = findItemByUrl(snapshot.collection.items, url);
    if (existing && dedupe === "error") {
      throw new PzzLinkError("duplicate", "Bookmark already exists", {
        id: existing.id,
        title: existing.title,
      });
    }
    if (existing && dedupe === "return_existing") {
      return { id: existing.id, created: false, existing: true };
    }

    let host = url;
    try {
      host = new URL(url).hostname;
    } catch {
      // keep raw URL
    }
    const title = (input.title || host || url).trim();
    const description = input.description ?? "";
    const comments = input.comments ?? "";
    const image = input.image ?? "";
    const plan = resolveTagsForWritePlan(
      snapshot,
      input.tags ?? [],
      input.create_missing_tags ?? true,
      now,
    );
    const statements = newTagStatements(db, plan.work.newTags);
    const itemIndex = statements.length;
    statements.push(
      itemInsertStatement(
        db,
        { title, description, url, comments, image, created_at: input.created_at ?? now() },
        now,
      ),
    );
    if (plan.tagIds.length > 0) statements.push(linksForLastInsertStatement(db, plan.tagIds));
    const results = await executeBatch(db, statements);
    const id = Number(results[itemIndex]?.meta.last_row_id ?? 0);
    return { id, created: true, existing: false, url };
  }, maxAttempts);
}

export type UpdateBookmarkD1Input = {
  id?: number | null;
  url?: string | null;
  new_url?: string | null;
  title?: string | null;
  description?: string | null;
  comments?: string | null;
  image?: string | null;
  tags?: TagRef[] | null;
  create_missing_tags?: boolean;
};

/**
 * Port of updateBookmark's transactional part (no metadata refetch, no image
 * cache cleanup). The caller resolves metadata into description/image first.
 */
export async function updateBookmarkD1(
  db: D1Database,
  input: UpdateBookmarkD1Input,
  options: D1RepositoryOptions = {},
): Promise<FullItem> {
  const { now, maxAttempts } = resolveOptions(options);
  if ((input.id === null || input.id === undefined) && !input.url) {
    throw new PzzLinkError("validation", "Provide either id or url");
  }

  return retryOnUnique(async () => {
    const snapshot = await loadCollectionSnapshotD1(db);
    const current =
      input.id !== null && input.id !== undefined
        ? findItemById(snapshot.collection.items, Number(input.id))
        : findItemByUrl(snapshot.collection.items, input.url ?? "");
    if (!current) throw new PzzLinkError("not_found", "Bookmark not found");

    const replaceTags = input.tags !== undefined && input.tags !== null;
    const finalTitle =
      input.title !== undefined && input.title !== null ? input.title : current.title;
    if (!finalTitle.trim()) throw new PzzLinkError("validation", "title cannot be empty");
    const finalUrl =
      input.new_url !== undefined && input.new_url !== null ? input.new_url : current.url;
    assertHttpUrl(finalUrl);
    const finalDescription =
      input.description !== undefined && input.description !== null
        ? input.description
        : current.description;
    const finalComments =
      input.comments !== undefined && input.comments !== null ? input.comments : current.comments;
    const finalImage =
      input.image !== undefined && input.image !== null ? input.image : current.image;
    if (finalImage !== "" && !isValidHttpUrl(finalImage)) {
      throw new PzzLinkError("validation", "image must be a valid http(s) URL");
    }

    const plan = replaceTags
      ? resolveTagsForWritePlan(
          snapshot,
          input.tags ?? [],
          input.create_missing_tags ?? false,
          now,
        )
      : null;
    const tagIds = plan ? plan.tagIds : current.tags;

    const statements = newTagStatements(db, plan?.work.newTags ?? []);
    statements.push(
      db
        .prepare(
          "UPDATE items SET title = ?, description = ?, url = ?, comments = ?, image = ?, updated_at = ? WHERE id = ?",
        )
        .bind(
          finalTitle,
          finalDescription,
          finalUrl,
          finalComments,
          finalImage,
          now(),
          current.id,
        ),
    );
    if (replaceTags) {
      statements.push(db.prepare("DELETE FROM items_tags WHERE item_id = ?").bind(current.id));
      if (tagIds.length > 0) statements.push(linksForItemStatement(db, current.id, tagIds));
    }
    await executeBatch(db, statements);

    const after = await loadCollectionSnapshotD1(db);
    const updated = findItemById(after.collection.items, current.id);
    if (!updated) throw new PzzLinkError("not_found", "Bookmark not found");
    return fullItem(updated, after.collection.paths);
  }, maxAttempts);
}

export type DeleteBookmarksD1Input = { ids: number[]; dry_run?: boolean };

export type DeleteBookmarksD1Result =
  | { dry_run: true; would_delete: CompactItem[]; missing: number[] }
  | { dry_run: false; deleted: number[]; missing: number[] };

export async function deleteBookmarksD1(
  db: D1Database,
  input: DeleteBookmarksD1Input,
): Promise<DeleteBookmarksD1Result> {
  if (!input.ids || input.ids.length === 0) {
    throw new PzzLinkError("validation", "ids cannot be empty");
  }
  const snapshot = await loadCollectionSnapshotD1(db);
  const itemsById = new Map(snapshot.collection.items.map((item) => [item.id, item]));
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
      would_delete: found.map((item) => compactItem(item, snapshot.collection.paths)),
      missing,
    };
  }

  const foundIds = found.map((item) => item.id);
  const idsJson = JSON.stringify(foundIds);
  await executeBatch(db, [
    db
      .prepare("DELETE FROM items_tags WHERE item_id IN (SELECT value FROM json_each(?))")
      .bind(idsJson),
    db.prepare("DELETE FROM items WHERE id IN (SELECT value FROM json_each(?))").bind(idsJson),
  ]);
  return { dry_run: false, deleted: foundIds, missing };
}

export type TagBookmarksD1Input = {
  ids: number[];
  add?: TagRef[] | null;
  remove?: TagRef[] | null;
  replace?: TagRef[] | null;
  create_missing?: boolean;
};

export type TagBookmarksD1Result = {
  updated: number;
  mode: "add" | "remove" | "replace";
  tag_ids?: number[];
};

export async function tagBookmarksD1(
  db: D1Database,
  input: TagBookmarksD1Input,
  options: D1RepositoryOptions = {},
): Promise<TagBookmarksD1Result> {
  const { now, maxAttempts } = resolveOptions(options);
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

  return retryOnUnique(async () => {
    const snapshot = await loadCollectionSnapshotD1(db);
    const itemsById = new Map(snapshot.collection.items.map((item) => [item.id, item]));
    const unknown = input.ids.filter((id) => !itemsById.has(Number(id)));
    if (unknown.length > 0) {
      throw new PzzLinkError("not_found", "Unknown bookmark ids", { ids: unknown });
    }

    let mode: "add" | "remove" | "replace";
    let addedIds: number[] = [];
    let plan: { work: WorkingTags; tagIds: number[] };
    if (input.replace !== null && input.replace !== undefined) {
      mode = "replace";
      plan = resolveTagsForWritePlan(snapshot, input.replace, input.create_missing ?? false, now);
      addedIds = plan.tagIds;
    } else if (input.add !== null && input.add !== undefined) {
      mode = "add";
      plan = resolveTagsForWritePlan(snapshot, input.add, input.create_missing ?? false, now);
      addedIds = plan.tagIds;
    } else {
      mode = "remove";
      plan = resolveTagsForWritePlan(snapshot, input.remove ?? [], false, now);
      addedIds = plan.tagIds;
    }

    const idsJson = JSON.stringify(ids);
    const tagsJson = JSON.stringify(addedIds);
    const statements = newTagStatements(db, plan.work.newTags);
    if (mode === "replace") {
      statements.push(
        db
          .prepare("DELETE FROM items_tags WHERE item_id IN (SELECT value FROM json_each(?))")
          .bind(idsJson),
      );
      if (addedIds.length > 0) {
        statements.push(
          db
            .prepare(
              "INSERT OR IGNORE INTO items_tags (item_id, tag_id) SELECT ids.value, tags.value FROM json_each(?) AS ids, json_each(?) AS tags",
            )
            .bind(idsJson, tagsJson),
        );
      }
    } else if (mode === "add") {
      if (addedIds.length > 0) {
        statements.push(
          db
            .prepare(
              "INSERT OR IGNORE INTO items_tags (item_id, tag_id) SELECT ids.value, tags.value FROM json_each(?) AS ids, json_each(?) AS tags",
            )
            .bind(idsJson, tagsJson),
        );
      }
    } else {
      statements.push(
        db
          .prepare(
            "DELETE FROM items_tags WHERE item_id IN (SELECT value FROM json_each(?)) AND tag_id IN (SELECT value FROM json_each(?))",
          )
          .bind(idsJson, tagsJson),
      );
    }
    statements.push(
      db
        .prepare("UPDATE items SET updated_at = ? WHERE id IN (SELECT value FROM json_each(?))")
        .bind(now(), idsJson),
    );
    await executeBatch(db, statements);

    if (mode === "replace") return { updated: input.ids.length, mode };
    return { updated: input.ids.length, mode, tag_ids: addedIds };
  }, maxAttempts);
}

// ------------------------------------------------------------------- tags

function validateColor(color: string): void {
  if (!(TAG_COLORS as readonly string[]).includes(color)) {
    throw new PzzLinkError("validation", `color must be one of ${TAG_COLORS.join(", ")}`);
  }
}

export type CreateTagD1Input = {
  title: string;
  parent?: TagRef | null;
  description?: string;
  color?: string | null;
  pinned?: boolean | null;
  create_missing_parents?: boolean;
};

export async function createTagD1(
  db: D1Database,
  input: CreateTagD1Input,
  options: D1RepositoryOptions = {},
): Promise<{ id: number; title: string; path: string }> {
  const { now, maxAttempts } = resolveOptions(options);
  const name = input.title.trim();
  if (!name) throw new PzzLinkError("validation", "title cannot be empty");
  const color = input.color || null;
  if (color) validateColor(color);

  return retryOnUnique(async () => {
    const snapshot = await loadCollectionSnapshotD1(db);
    const work = createWorkingTags(snapshot);
    let fullPath = name;
    if (input.parent) {
      const parentId = resolveTagForWritePlan(
        work,
        input.parent,
        input.create_missing_parents ?? true,
        now,
      );
      const parentPath = work.paths.get(parentId);
      if (!parentPath) {
        throw new PzzLinkError("not_found", `Parent '${input.parent}' cannot be resolved`);
      }
      fullPath = `${parentPath}/${name}`;
    }

    const tagId = ensureTagPathPlan(work, fullPath, "", now);
    const row = work.tags.get(tagId) as TagRow;
    const statements = newTagStatements(db, work.newTags);
    const stamp = now();
    if (input.description && !row.description) {
      row.description = input.description;
      row.updated_at = stamp;
      statements.push(
        db
          .prepare("UPDATE tags SET description = ?, updated_at = ? WHERE id = ?")
          .bind(input.description, stamp, tagId),
      );
    }
    if (color) {
      row.color = color;
      row.updated_at = stamp;
      statements.push(
        db.prepare("UPDATE tags SET color = ?, updated_at = ? WHERE id = ?").bind(color, stamp, tagId),
      );
    }
    if (input.pinned !== null && input.pinned !== undefined) {
      row.pinned = input.pinned ? 1 : 0;
      row.updated_at = stamp;
      statements.push(
        db
          .prepare("UPDATE tags SET pinned = ?, updated_at = ? WHERE id = ?")
          .bind(input.pinned ? 1 : 0, stamp, tagId),
      );
    }
    await executeBatch(db, statements);
    return { id: tagId, title: row.title, path: work.paths.get(tagId) ?? "" };
  }, maxAttempts);
}

export type UpdateTagD1Input = {
  tag: TagRef;
  title?: string | null;
  description?: string | null;
  color?: string | null;
  pinned?: boolean | null;
  parent?: TagRef | null;
};

export async function updateTagD1(
  db: D1Database,
  input: UpdateTagD1Input,
  options: D1RepositoryOptions = {},
): Promise<{ id: number; path: string }> {
  const { now, maxAttempts } = resolveOptions(options);
  return retryOnUnique(async () => {
    const snapshot = await loadCollectionSnapshotD1(db);
    const collection = snapshot.collection;
    const tagId = resolveTagRef(collection, input.tag);
    const current = collection.tags.get(tagId) as TagRow;

    const title = (input.title ?? current.title).trim();
    if (!title) throw new PzzLinkError("validation", "title cannot be empty");
    const description = (input.description ?? current.description).trim();
    const color = input.color || null;
    if (color) validateColor(color);
    const pinned =
      input.pinned !== null && input.pinned !== undefined ? input.pinned : Boolean(current.pinned);
    const work = createWorkingTags(snapshot);
    const parentId = input.parent
      ? resolveTagForWritePlan(work, input.parent, false, now)
      : current.parent;

    if (parentId === tagId) {
      throw new PzzLinkError("validation", "Tag cannot be the same as parent");
    }
    if (parentId !== 0 && descendants(collection, tagId).has(parentId)) {
      throw new PzzLinkError("validation", "Cannot move a tag under one of its descendants");
    }

    try {
      await executeBatch(db, [
        db
          .prepare(
            "UPDATE tags SET title = ?, description = ?, parent = ?, color = ?, pinned = ?, updated_at = ? WHERE id = ?",
          )
          .bind(title, description, parentId, color ?? current.color, pinned ? 1 : 0, now(), tagId),
      ]);
    } catch (error) {
      if (errorMessage(error).includes("UNIQUE constraint failed")) {
        throw new PzzLinkError("conflict", `A tag named '${title}' already exists under this parent`);
      }
      throw error;
    }

    const after = await loadCollectionSnapshotD1(db);
    return { id: tagId, path: after.collection.paths.get(tagId) ?? "" };
  }, maxAttempts);
}

export type DeleteTagD1Input = { tag: TagRef; mode?: string; dry_run?: boolean };

export type DeleteTagD1Result = {
  dry_run: boolean;
  tags: number[];
  bookmarks: number;
  mode: string;
};

export async function deleteTagD1(
  db: D1Database,
  input: DeleteTagD1Input,
  options: { onDeleteItems?: (itemIds: number[]) => void | Promise<void> } = {},
): Promise<DeleteTagD1Result> {
  const mode = input.mode ?? "detach";
  if (mode !== "detach" && mode !== "delete_items") {
    throw new PzzLinkError("validation", "mode must be detach or delete_items");
  }
  const snapshot = await loadCollectionSnapshotD1(db);
  const collection = snapshot.collection;
  const tagId = resolveTagRef(collection, input.tag);
  const subtree = descendants(collection, tagId);
  const sortedTags = [...subtree].sort((a, b) => a - b);
  const affected = collection.items
    .filter((item) => item.tags.some((tag) => subtree.has(tag)))
    .map((item) => item.id);

  if (input.dry_run ?? true) {
    return { dry_run: true, tags: sortedTags, bookmarks: affected.length, mode };
  }

  const tagsJson = JSON.stringify(sortedTags);
  const statements = [
    db
      .prepare("DELETE FROM items_tags WHERE tag_id IN (SELECT value FROM json_each(?))")
      .bind(tagsJson),
  ];
  if (mode === "delete_items" && affected.length > 0) {
    const itemsJson = JSON.stringify(affected);
    statements.push(
      db
        .prepare("DELETE FROM items_tags WHERE item_id IN (SELECT value FROM json_each(?))")
        .bind(itemsJson),
      db.prepare("DELETE FROM items WHERE id IN (SELECT value FROM json_each(?))").bind(itemsJson),
    );
  }
  statements.push(
    db.prepare("DELETE FROM tags WHERE id IN (SELECT value FROM json_each(?))").bind(tagsJson),
  );
  await executeBatch(db, statements);

  if (mode === "delete_items" && affected.length > 0) await options.onDeleteItems?.(affected);
  return { dry_run: false, tags: sortedTags, bookmarks: affected.length, mode };
}

// ------------------------------------------------------- bulk import helper

export type BulkItemInput = {
  values: ItemValues;
  tagIds: number[];
};

/**
 * Insert many already-parsed bookmarks in chunked batches (each chunk is one
 * atomic transaction). Used by the MCP import tool after parsing/validation:
 * a 25 MB import must NOT be one giant batch (30 s query limit, Free-plan
 * invocation limits, huge write lock). Partial failure leaves earlier chunks
 * committed; callers should report imported/skipped counts or pre-validate.
 */
export async function bulkInsertItemsD1(
  db: D1Database,
  rows: BulkItemInput[],
  options: D1RepositoryOptions & { chunkSize?: number } = {},
): Promise<number[]> {
  const { now } = resolveOptions(options);
  const chunkSize = Math.max(1, Math.min(options.chunkSize ?? 50, 50));
  const ids: number[] = [];
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const chunk = rows.slice(offset, offset + chunkSize);
    const statements: D1PreparedStatement[] = [];
    const itemIndexes: number[] = [];
    for (const row of chunk) {
      itemIndexes.push(statements.length);
      statements.push(itemInsertStatement(db, row.values, now));
      if (row.tagIds.length > 0) statements.push(linksForLastInsertStatement(db, row.tagIds));
    }
    const results = await executeBatch(db, statements);
    for (const index of itemIndexes) {
      ids.push(Number(results[index]?.meta.last_row_id ?? 0));
    }
  }
  return ids;
}
