import {
  compactItem,
  descendants,
  findItemById,
  findItemByUrl,
  loadCollection,
  paginate,
  resolveTagRef,
} from "./collection.ts";
import { PzzLinkError } from "./errors.ts";
import { isoUtcNow } from "./time.ts";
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
import { normalizeUrl, urlHostname } from "./url.ts";

// ----------------------------------------------------------------- status

export type PzzLinkStatus = {
  base_url: string;
  version: string;
  latest_version: string;
  username: string;
  role: string;
  write_enabled: boolean;
  items: number;
  tags: number;
  latency_ms: number;
};

export async function pzzLinkStatus(
  db: D1Database,
  options: { version: string; siteUrl: string; writeEnabled: boolean },
): Promise<PzzLinkStatus> {
  const started = performance.now();
  const [itemsResult, tagsResult] = await db.batch<{ count: number }>([
    db.prepare("SELECT COUNT(*) AS count FROM items"),
    db.prepare("SELECT COUNT(*) AS count FROM tags"),
  ]);
  const items = Number(itemsResult?.results?.[0]?.count ?? 0);
  const tags = Number(tagsResult?.results?.[0]?.count ?? 0);
  return {
    base_url: options.siteUrl,
    version: options.version,
    latest_version: "",
    username: "pzz-link",
    role: options.writeEnabled ? "owner" : "reader",
    write_enabled: options.writeEnabled,
    items,
    tags,
    latency_ms: Math.round((performance.now() - started) * 10) / 10,
  };
}

// ----------------------------------------------------------------- queries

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

export async function listBookmarks(
  db: D1Database,
  input: ListBookmarksInput = {},
): Promise<Page<CompactItem>> {
  const collection = await loadCollection(db);
  const filtered = filterItems(collection, input);
  const sorted = sortItems(filtered, input.sort ?? "created_desc");
  return paginate(
    sorted.map((item) => compactItem(item, collection.paths)),
    input.limit ?? 50,
    input.offset ?? 0,
  );
}

export type GetBookmarkInput = { id?: number | null; url?: string | null };

export async function getBookmark(db: D1Database, input: GetBookmarkInput): Promise<FullItem> {
  if ((input.id === null || input.id === undefined) && !input.url) {
    throw new PzzLinkError("validation", "Provide either id or url");
  }
  const collection = await loadCollection(db);
  const item =
    input.id !== null && input.id !== undefined
      ? findItemById(collection.items, Number(input.id))
      : findItemByUrl(collection.items, input.url ?? "");
  if (!item) throw new PzzLinkError("not_found", "Bookmark not found");
  return {
    ...compactItem(item, collection.paths),
    comments: item.comments,
    image: item.image,
  };
}

export type SearchBookmarksInput = {
  query: string;
  tag?: TagRef | null;
  domain?: string | null;
  limit?: number;
  offset?: number;
};

export async function searchBookmarks(
  db: D1Database,
  input: SearchBookmarksInput,
): Promise<Page<CompactItem>> {
  const needle = input.query.toLocaleLowerCase().trim();
  if (!needle) throw new PzzLinkError("validation", "query cannot be empty");
  const collection = await loadCollection(db);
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

// -------------------------------------------------------------------- tags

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
  bookmarks?: Page<CompactItem>;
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

// ------------------------------------------------------------------- stats

export type CollectionStats = {
  items: number;
  tags: number;
  untagged: number;
  without_description: number;
  duplicate_items: number;
  duplicate_groups: number;
  folders: Record<string, number>;
  top_domains: Record<string, number>;
};

export async function collectionStats(db: D1Database): Promise<CollectionStats> {
  const collection = await loadCollection(db);
  const topLevel = new Map<number, string>();
  for (const tag of collection.tags.values()) {
    if (!tag.parent) topLevel.set(tag.id, tag.title);
  }
  const folderCounts = new Map<string, number>();
  const domainCounts = new Map<string, number>();
  const urlGroups = new Map<string, number>();
  let untagged = 0;
  let descriptions = 0;

  for (const item of collection.items) {
    if (item.tags.length === 0) untagged += 1;
    for (const tagId of item.tags) {
      let root = tagId;
      let guard = 0;
      while (collection.tags.get(root)?.parent && guard < collection.tags.size) {
        root = collection.tags.get(root)?.parent ?? 0;
        guard += 1;
      }
      const label = topLevel.get(root) ?? collection.paths.get(root) ?? String(root);
      folderCounts.set(label, (folderCounts.get(label) ?? 0) + 1);
    }
    if (item.description) descriptions += 1;
    const host = urlHostname(item.url);
    if (host) domainCounts.set(host, (domainCounts.get(host) ?? 0) + 1);
    const key = normalizeUrl(item.url);
    urlGroups.set(key, (urlGroups.get(key) ?? 0) + 1);
  }

  let duplicateItems = 0;
  let duplicateGroups = 0;
  for (const count of urlGroups.values()) {
    if (count > 1) {
      duplicateItems += count - 1;
      duplicateGroups += 1;
    }
  }

  const sortedEntries = (map: Map<string, number>): [string, number][] =>
    [...map.entries()].sort((a, b) => b[1] - a[1]);

  return {
    items: collection.items.length,
    tags: collection.tags.size,
    untagged,
    without_description: collection.items.length - descriptions,
    duplicate_items: duplicateItems,
    duplicate_groups: duplicateGroups,
    folders: Object.fromEntries(sortedEntries(folderCounts)),
    top_domains: Object.fromEntries(sortedEntries(domainCounts).slice(0, 15)),
  };
}

export type DuplicateGroup = {
  key: string;
  keeper: CompactItem;
  duplicates: CompactItem[];
};

/** Longest-common-subsequence similarity in [0, 1] (difflib-like ratio). */
export function titleSimilarity(left: string, right: string): number {
  if (left.length === 0 && right.length === 0) return 1;
  const total = left.length + right.length;
  if (total === 0) return 0;
  let previous = new Uint32Array(right.length + 1);
  let current = new Uint32Array(right.length + 1);
  for (let i = 1; i <= left.length; i += 1) {
    for (let j = 1; j <= right.length; j += 1) {
      if (left[i - 1] === right[j - 1]) {
        current[j] = (previous[j - 1] ?? 0) + 1;
      } else {
        const up = previous[j] ?? 0;
        const leftCell = current[j - 1] ?? 0;
        current[j] = Math.max(up, leftCell);
      }
    }
    [previous, current] = [current, previous];
    current.fill(0);
  }
  return (2 * (previous[right.length] ?? 0)) / total;
}

export type FindDuplicatesInput = {
  scope?: TagRef | null;
  include_title_similarity?: boolean;
};

export async function findDuplicates(
  db: D1Database,
  input: FindDuplicatesInput = {},
): Promise<{ groups: DuplicateGroup[]; total: number }> {
  const collection: Collection = await loadCollection(db);
  let items: ItemRecord[] = collection.items;
  if (input.scope !== null && input.scope !== undefined && input.scope !== "") {
    const tagId = resolveTagRef(collection, input.scope);
    const subtree = descendants(collection, tagId);
    items = items.filter((item) => item.tags.some((tagIdInItem) => subtree.has(tagIdInItem)));
  }

  const urlGroups = new Map<string, ItemRecord[]>();
  for (const item of items) {
    const key = normalizeUrl(item.url);
    const rows = urlGroups.get(key);
    if (rows) rows.push(item);
    else urlGroups.set(key, [item]);
  }

  const groups: DuplicateGroup[] = [];
  for (const [key, rows] of urlGroups) {
    if (rows.length < 2) continue;
    const sorted = [...rows].sort((a, b) => a.id - b.id);
    groups.push({
      key,
      keeper: compactItem(sorted[0] as ItemRecord, collection.paths),
      duplicates: sorted.slice(1).map((item) => compactItem(item, collection.paths)),
    });
  }

  if (input.include_title_similarity) {
    const duplicateKeys = new Set(groups.map((group) => group.key));
    const remaining = items.filter((item) => !duplicateKeys.has(normalizeUrl(item.url)));
    for (let i = 0; i < remaining.length; i += 1) {
      for (let j = i + 1; j < remaining.length; j += 1) {
        const left = remaining[i] as ItemRecord;
        const right = remaining[j] as ItemRecord;
        if (!left.title.trim()) continue;
        const ratio = titleSimilarity(
          left.title.toLocaleLowerCase(),
          right.title.toLocaleLowerCase(),
        );
        if (ratio >= 0.92) {
          groups.push({
            key: `title:${ratio.toFixed(2)}`,
            keeper: compactItem(left, collection.paths),
            duplicates: [compactItem(right, collection.paths)],
          });
        }
      }
    }
  }

  return { groups, total: groups.length };
}

// ------------------------------------------------------------------ export

export type ExportInput = {
  format?: string;
  scope?: TagRef | null;
  include_metadata?: boolean;
};

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export async function exportBookmarks(
  db: D1Database,
  input: ExportInput = {},
): Promise<{ format: string; content: string; count: number }> {
  const format = input.format ?? "json";
  const includeMetadata = input.include_metadata ?? true;
  const collection = await loadCollection(db);
  let items: ItemRecord[] = collection.items;
  if (input.scope !== null && input.scope !== undefined && input.scope !== "") {
    const tagId = resolveTagRef(collection, input.scope);
    const subtree = descendants(collection, tagId);
    items = items.filter((item) => item.tags.some((tagIdInItem) => subtree.has(tagIdInItem)));
  }
  const paths = collection.paths;

  if (format === "json") {
    const tags = [...collection.tags.values()]
      .map((tag) => ({
        path: paths.get(tag.id) ?? "",
        title: tag.title,
        description: tag.description,
        color: tag.color || "gray",
        pinned: Boolean(tag.pinned),
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const document = {
      version: 1,
      exported_at: isoUtcNow(),
      tags,
      bookmarks: items.map((item) => ({
        title: item.title,
        url: item.url,
        description: includeMetadata ? item.description : "",
        comments: includeMetadata ? item.comments : "",
        image: includeMetadata ? item.image : "",
        created_at: item.created_at,
        tags: item.tags.map((tagId) => paths.get(tagId) ?? String(tagId)),
      })),
    };
    return { format: "json", content: JSON.stringify(document, null, 2), count: items.length };
  }

  if (format === "csv") {
    const lines: string[] = [
      ["id", "title", "url", "description", "comments", "image", "created_at", "tags"].join(","),
    ];
    for (const item of items) {
      const row = [
        String(item.id),
        item.title,
        item.url,
        includeMetadata ? item.description : "",
        includeMetadata ? item.comments : "",
        includeMetadata ? item.image : "",
        item.created_at ?? "",
        item.tags.map((tagId) => paths.get(tagId) ?? String(tagId)).join(" ; "),
      ];
      lines.push(row.map(csvEscape).join(","));
    }
    return { format: "csv", content: `${lines.join("\r\n")}\r\n`, count: items.length };
  }

  if (format === "markdown") {
    const byFolder = new Map<string, ItemRecord[]>();
    for (const item of items) {
      let root = "Unsorted";
      for (const tagId of item.tags) {
        const path = paths.get(tagId) ?? "";
        if (path) {
          root = path.split("/")[0] ?? "Unsorted";
          break;
        }
      }
      const list = byFolder.get(root);
      if (list) list.push(item);
      else byFolder.set(root, [item]);
    }
    const lines: string[] = ["# pzz-link export", ""];
    for (const folder of [...byFolder.keys()].sort()) {
      lines.push(`## ${folder}`, "");
      const rows = [...(byFolder.get(folder) ?? [])].sort((a, b) => {
        const left = a.title.toLocaleLowerCase();
        const right = b.title.toLocaleLowerCase();
        return left < right ? -1 : left > right ? 1 : 0;
      });
      for (const item of rows) {
        const label = item.title || item.url;
        lines.push(`- [${label}](${item.url})`);
        if (includeMetadata && item.description) lines.push(`  ${item.description}`);
      }
      lines.push("");
    }
    return { format: "markdown", content: lines.join("\n"), count: items.length };
  }

  throw new PzzLinkError("validation", "format must be json, csv or markdown");
}
