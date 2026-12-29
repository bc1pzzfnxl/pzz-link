export type TagRow = {
  id: number;
  title: string;
  description: string;
  color: string;
  parent: number;
  pinned: number;
  created_at: string | null;
  updated_at: string | null;
};

export type TagTree = {
  tags: Map<number, TagRow>;
  /** tag id -> full path (`Dev/Tooling/DB`). */
  paths: Map<number, string>;
  /** parent id (0 for roots) -> child ids sorted by title. */
  children: Map<number, number[]>;
};

/**
 * Compact, cacheable description of the tag tree and its distinct subtree
 * counts. Computed once from the full links list (the same semantics as the
 * Bun viewer's `buildSidebarModel`) and reused by every page.
 */
export type SidebarSnapshot = {
  v: 1;
  tags: TagRow[];
  counts: [number, number][];
  totalItems: number;
  untaggedCount: number;
};

export type SidebarModel = TagTree & {
  counts: Map<number, number>;
  pinnedRoots: number[];
  otherRoots: number[];
  totalItems: number;
  untaggedCount: number;
  activeTagId: number | null;
  untaggedActive: boolean;
  openIds: Set<number>;
};

export function compareTitles(a: string, b: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left < right) return -1;
  if (left > right) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function buildTagTree(rows: TagRow[]): TagTree {
  const tags = new Map<number, TagRow>();
  for (const row of rows) tags.set(row.id, row);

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
  return { tags, paths, children };
}

/**
 * Compute distinct-bookmark subtree counts and item totals from the raw
 * `items_tags` pairs. A bookmark is counted once per tag subtree even when it
 * carries several tags in that subtree.
 */
export function buildSidebarSnapshot(
  tags: TagRow[],
  links: Array<[number, number]>,
  totalItems: number,
): SidebarSnapshot {
  const byId = new Map<number, TagRow>();
  for (const tag of tags) byId.set(tag.id, tag);

  const itemTags = new Map<number, Set<number>>();
  for (const [itemId, tagId] of links) {
    const existing = itemTags.get(itemId);
    if (existing) existing.add(tagId);
    else itemTags.set(itemId, new Set([tagId]));
  }

  const sets = new Map<number, Set<number>>();
  for (const [itemId, tagIds] of itemTags) {
    for (const tagId of tagIds) {
      let cursor = tagId;
      let guard = 0;
      while (cursor && byId.has(cursor) && guard < 1000) {
        guard += 1;
        let set = sets.get(cursor);
        if (!set) {
          set = new Set<number>();
          sets.set(cursor, set);
        }
        set.add(itemId);
        cursor = byId.get(cursor)?.parent ?? 0;
      }
    }
  }

  const counts: [number, number][] = [];
  for (const tag of tags) counts.push([tag.id, sets.get(tag.id)?.size ?? 0]);

  const taggedItems = itemTags.size;
  return {
    v: 1,
    tags,
    counts,
    totalItems,
    untaggedCount: Math.max(0, totalItems - taggedItems),
  };
}

export function buildSidebarModel(
  snapshot: SidebarSnapshot,
  activeTagId: number | null,
  untaggedActive = false,
): SidebarModel {
  const tree = buildTagTree(snapshot.tags);
  const counts = new Map<number, number>();
  for (const [tagId, count] of snapshot.counts) counts.set(tagId, count);

  const roots = tree.children.get(0) ?? [];
  const pinnedRoots = roots.filter((id) => Boolean(tree.tags.get(id)?.pinned));
  const otherRoots = roots.filter((id) => !tree.tags.get(id)?.pinned);

  const openIds = new Set<number>();
  let cursor = activeTagId;
  const seen = new Set<number>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    openIds.add(cursor);
    cursor = tree.tags.get(cursor)?.parent ?? 0;
  }

  return {
    ...tree,
    counts,
    pinnedRoots,
    otherRoots,
    totalItems: snapshot.totalItems,
    untaggedCount: snapshot.untaggedCount,
    activeTagId,
    untaggedActive,
    openIds,
  };
}
