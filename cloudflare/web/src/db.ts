import {
  buildSidebarSnapshot,
  type SidebarSnapshot,
  type TagRow,
  type TagTree,
} from "./sidebar.ts";
import type { D1DatabaseLike } from "./types.ts";

const ITEM_COLUMNS = "id, title, description, url, comments, image, created_at, updated_at";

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

export type CompactItemRow = {
  id: number;
  title: string;
  description: string;
  url: string;
  created_at: string | null;
  updated_at: string | null;
  has_image: boolean;
  tag_ids: number[];
  tag_paths: string[];
};

export type FullItemRow = CompactItemRow & {
  comments: string;
  image: string;
};

export type PageResult = {
  items: CompactItemRow[];
  total: number;
  page: number;
  totalPages: number;
};

export type PageQuery =
  | { kind: "all" | "untagged"; page: number }
  | { kind: "tag"; tagId: number; page: number }
  | { kind: "search"; q: string; page: number };

type RawRow = Record<string, unknown>;

function asString(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function asNullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function asNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function mapTag(row: RawRow): TagRow {
  return {
    id: asNumber(row.id),
    title: asString(row.title),
    description: asString(row.description),
    color: asString(row.color) || "gray",
    parent: asNumber(row.parent),
    pinned: asNumber(row.pinned),
    created_at: asNullableString(row.created_at),
    updated_at: asNullableString(row.updated_at),
  };
}

function mapItem(row: RawRow): ItemRow {
  return {
    id: asNumber(row.id),
    title: asString(row.title),
    description: asString(row.description),
    url: asString(row.url),
    comments: asString(row.comments),
    image: asString(row.image),
    created_at: asNullableString(row.created_at),
    updated_at: asNullableString(row.updated_at),
  };
}

function mapLinks(rows: RawRow[]): Array<[number, number]> {
  return rows.map((row) => [asNumber(row.item_id), asNumber(row.tag_id)] as [number, number]);
}

/**
 * One batched D1 round trip: tags, raw item/tag links and the item total.
 * Reads every row once; callers cache the rendered snapshot (sidebar TTL).
 */
export async function loadSidebarSnapshot(db: D1DatabaseLike): Promise<SidebarSnapshot> {
  const [tagResult, linkResult, countResult] = await db.batch([
    db.prepare(
      "SELECT id, title, description, color, parent, pinned, created_at, updated_at FROM tags ORDER BY id",
    ),
    db.prepare("SELECT item_id, tag_id FROM items_tags ORDER BY item_id, tag_id"),
    db.prepare("SELECT COUNT(*) AS total FROM items"),
  ]);
  const tags = (tagResult?.results ?? []).map(mapTag);
  const links = mapLinks(linkResult?.results ?? []);
  const total = asNumber(countResult?.results?.[0]?.total);
  return buildSidebarSnapshot(tags, links, total);
}

/** Load the tag-id lists for up to `limit` items in one query (D1 binds max 100 params). */
async function attachTags(
  db: D1DatabaseLike,
  rows: ItemRow[],
  paths: Map<number, string>,
): Promise<CompactItemRow[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const tagsByItem = new Map<number, number[]>();
  const chunkSize = 100;
  for (let start = 0; start < ids.length; start += chunkSize) {
    const chunk = ids.slice(start, start + chunkSize);
    const placeholders = chunk.map(() => "?").join(", ");
    const result = await db
      .prepare(
        `SELECT item_id, tag_id FROM items_tags WHERE item_id IN (${placeholders}) ORDER BY item_id, tag_id`,
      )
      .bind(...chunk)
      .all();
    for (const row of result.results ?? []) {
      const itemId = asNumber(row.item_id);
      const tagId = asNumber(row.tag_id);
      const existing = tagsByItem.get(itemId);
      if (existing) existing.push(tagId);
      else tagsByItem.set(itemId, [tagId]);
    }
  }
  return rows.map((row) => {
    const tagIds = tagsByItem.get(row.id) ?? [];
    const compact: CompactItemRow = {
      id: row.id,
      title: row.title,
      description: row.description,
      url: row.url,
      created_at: row.created_at,
      updated_at: row.updated_at,
      has_image: row.image !== "",
      tag_ids: tagIds,
      tag_paths: tagIds.map((tagId) => paths.get(tagId) ?? String(tagId)),
    };
    return compact;
  });
}

type CountedRow = { total_count?: unknown };

function listFilter(query: PageQuery): {
  prefix: string;
  where: string;
  params: unknown[];
} {
  if (query.kind === "untagged") {
    return {
      prefix: "",
      where: "WHERE NOT EXISTS (SELECT 1 FROM items_tags it WHERE it.item_id = i.id)",
      params: [],
    };
  }
  if (query.kind === "tag") {
    return {
      prefix:
        "WITH RECURSIVE subtree(id) AS (SELECT ? UNION SELECT t.id FROM tags t JOIN subtree s ON t.parent = s.id) ",
      where:
        "WHERE EXISTS (SELECT 1 FROM items_tags it JOIN subtree s ON s.id = it.tag_id WHERE it.item_id = i.id)",
      params: [query.tagId],
    };
  }
  return { prefix: "", where: "", params: [] };
}

async function countList(db: D1DatabaseLike, prefix: string, where: string, params: unknown[]) {
  const result = await db
    .prepare(`${prefix}SELECT COUNT(*) AS total FROM items i ${where}`)
    .bind(...params)
    .all();
  return asNumber(result.results?.[0]?.total);
}

async function queryListPage(
  db: D1DatabaseLike,
  prefix: string,
  where: string,
  params: unknown[],
  pageSize: number,
  offset: number,
): Promise<RawRow[]> {
  const result = await db
    .prepare(
      `${prefix}SELECT i.id, i.title, i.description, i.url, i.comments, i.image, i.created_at, i.updated_at, COUNT(*) OVER() AS total_count FROM items i ${where} ORDER BY i.id DESC LIMIT ? OFFSET ?`,
    )
    .bind(...params, pageSize, offset)
    .all();
  return result.results ?? [];
}

const SEARCH_SCORE = `CASE
  WHEN instr(lower(i.title), ?) > 0 THEN 3
  WHEN instr(lower(i.description), ?) > 0 THEN 2
  WHEN instr(lower(i.comments), ?) > 0 THEN 2
  WHEN instr(lower(i.url), ?) > 0 THEN 1
  ELSE 0 END`;

async function countSearch(db: D1DatabaseLike, needle: string): Promise<number> {
  const result = await db
    .prepare(
      `SELECT COUNT(*) AS total FROM (SELECT ${SEARCH_SCORE} AS score FROM items i) WHERE score > 0`,
    )
    .bind(needle, needle, needle, needle)
    .all();
  return asNumber(result.results?.[0]?.total);
}

async function querySearchPage(
  db: D1DatabaseLike,
  needle: string,
  pageSize: number,
  offset: number,
): Promise<RawRow[]> {
  const result = await db
    .prepare(
      `SELECT *, COUNT(*) OVER() AS total_count FROM (SELECT i.id, i.title, i.description, i.url, i.comments, i.image, i.created_at, i.updated_at, ${SEARCH_SCORE} AS score FROM items i) AS ranked WHERE score > 0 ORDER BY score DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .bind(needle, needle, needle, needle, pageSize, offset)
    .all();
  return result.results ?? [];
}

/**
 * SQL-backed page load (no full-collection snapshot). Order matches the Bun
 * viewer: `created_desc` is `id DESC` in src/domain/items.ts.
 * `page` is 1-based; out-of-range pages fall back to the last page like Bun.
 */
export async function loadPage(
  db: D1DatabaseLike,
  tree: TagTree,
  query: PageQuery,
  pageSize: number,
  maxPage: number,
): Promise<PageResult> {
  const requested = Math.min(Math.max(1, Math.trunc(query.page) || 1), maxPage);

  if (query.kind === "search") {
    const needle = query.q.trim().toLowerCase();
    if (!needle) return { items: [], total: 0, page: 1, totalPages: 1 };
    let offset = (requested - 1) * pageSize;
    let rows = await querySearchPage(db, needle, pageSize, offset);
    let total: number;
    let page = requested;
    if (rows.length === 0 && requested > 1) {
      total = await countSearch(db, needle);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      page = Math.min(requested, totalPages);
      offset = (page - 1) * pageSize;
      rows = await querySearchPage(db, needle, pageSize, offset);
      if (rows.length === 0) return { items: [], total, page, totalPages };
    } else {
      total = asNumber((rows[0] as CountedRow | undefined)?.total_count);
    }
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(page, totalPages);
    const items = await attachTags(db, rows.map(mapItem), tree.paths);
    return { items, total, page, totalPages };
  }

  const { prefix, where, params } = listFilter(query);
  let offset = (requested - 1) * pageSize;
  let rows = await queryListPage(db, prefix, where, params, pageSize, offset);
  let total: number;
  let page = requested;
  if (rows.length === 0 && requested > 1) {
    total = await countList(db, prefix, where, params);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(requested, totalPages);
    offset = (page - 1) * pageSize;
    rows = await queryListPage(db, prefix, where, params, pageSize, offset);
    if (rows.length === 0) return { items: [], total, page, totalPages };
  } else {
    total = asNumber((rows[0] as CountedRow | undefined)?.total_count);
  }
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  page = Math.min(page, totalPages);
  const items = await attachTags(db, rows.map(mapItem), tree.paths);
  return { items, total, page, totalPages };
}

/** Load one bookmark with its tags (2 small D1 queries). */
export async function loadItem(
  db: D1DatabaseLike,
  id: number,
  paths: Map<number, string>,
): Promise<FullItemRow | null> {
  const row = await db
    .prepare(`SELECT ${ITEM_COLUMNS} FROM items WHERE id = ?`)
    .bind(id)
    .first<RawRow>();
  if (!row) return null;
  const item = mapItem(row);
  const [compact] = await attachTags(db, [item], paths);
  if (!compact) return null;
  return { ...compact, comments: item.comments, image: item.image };
}

/** Tiny lookup for /img/:id: never loads the collection. */
export async function loadItemImage(
  db: D1DatabaseLike,
  id: number,
): Promise<{ image: string; updated_at: string | null; created_at: string | null } | null> {
  const row = await db
    .prepare("SELECT image, updated_at, created_at FROM items WHERE id = ?")
    .bind(id)
    .first<RawRow>();
  if (!row) return null;
  return {
    image: asString(row.image),
    updated_at: asNullableString(row.updated_at),
    created_at: asNullableString(row.created_at),
  };
}

export type SitemapRow = {
  id: number;
  created_at: string | null;
  updated_at: string | null;
};

/** Minimal row set for /sitemap.xml: ids and last-modified dates only. */
export async function loadSitemapRows(db: D1DatabaseLike): Promise<SitemapRow[]> {
  const result = await db.prepare("SELECT id, created_at, updated_at FROM items ORDER BY id").all();
  return (result.results ?? []).map((row) => ({
    id: asNumber(row.id),
    created_at: asNullableString(row.created_at),
    updated_at: asNullableString(row.updated_at),
  }));
}

export async function loadTotalItems(db: D1DatabaseLike): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS total FROM items").first<RawRow>();
  return asNumber(row?.total);
}

export async function loadAllLinks(db: D1DatabaseLike): Promise<Array<[number, number]>> {
  const result = await db
    .prepare("SELECT item_id, tag_id FROM items_tags ORDER BY item_id, tag_id")
    .all();
  return mapLinks(result.results ?? []);
}

/** All items for the optional INSTANT_UI=inline snapshot; capped to avoid large reads. */
export async function loadAllItems(db: D1DatabaseLike, maxItems: number): Promise<ItemRow[]> {
  const result = await db
    .prepare(`SELECT ${ITEM_COLUMNS} FROM items ORDER BY id DESC LIMIT ?`)
    .bind(maxItems + 1)
    .all();
  return (result.results ?? []).map(mapItem);
}
