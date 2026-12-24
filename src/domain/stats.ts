import type { Database } from "bun:sqlite";
import type { AppConfig } from "../config.ts";
import { compactItem, descendants, loadCollection, resolveTagRef } from "./collection.ts";
import type { Collection, CompactItem, ItemRecord, TagRef } from "./types.ts";
import { normalizeUrl, urlHostname } from "./url.ts";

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

/** Health/status summary for MCP clients (status fields kept from the legacy server). */
// @lat: [[lat#Search, stats and duplicates]]
export function pzzLinkStatus(db: Database, config: AppConfig): PzzLinkStatus {
  const started = performance.now();
  const items = Number(
    (db.query("SELECT COUNT(*) AS count FROM items").get() as { count: number }).count,
  );
  const tags = Number(
    (db.query("SELECT COUNT(*) AS count FROM tags").get() as { count: number }).count,
  );
  return {
    base_url: config.siteUrl,
    version: config.version,
    latest_version: "",
    username: "pzz-link",
    role: config.writeEnabled ? "owner" : "reader",
    write_enabled: config.writeEnabled,
    items,
    tags,
    latency_ms: Math.round((performance.now() - started) * 10) / 10,
  };
}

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

export function collectionStats(db: Database): CollectionStats {
  const collection = loadCollection(db);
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

  // Stable sort: ties keep insertion order, like Python's Counter.most_common().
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

export function findDuplicates(
  db: Database,
  input: FindDuplicatesInput = {},
): { groups: DuplicateGroup[]; total: number } {
  const collection: Collection = loadCollection(db);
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
