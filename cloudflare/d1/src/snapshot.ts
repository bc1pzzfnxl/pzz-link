import type { ItemRow, TagRow } from "../../../src/domain/types.ts";

export type LinkRow = { item_id: number; tag_id: number };

/** Raw rows of the three bookmark tables, without any derived tag paths. */
export type Snapshot = {
  items: ItemRow[];
  tags: TagRow[];
  links: LinkRow[];
};

export type SnapshotCounts = { items: number; tags: number; links: number };

export function snapshotCounts(snapshot: Snapshot): SnapshotCounts {
  return {
    items: snapshot.items.length,
    tags: snapshot.tags.length,
    links: snapshot.links.length,
  };
}

function normalizeItem(row: ItemRow): ItemRow {
  return {
    id: Number(row.id),
    title: String(row.title ?? ""),
    description: String(row.description ?? ""),
    url: String(row.url ?? ""),
    comments: String(row.comments ?? ""),
    image: String(row.image ?? ""),
    created_at: row.created_at === null || row.created_at === undefined ? null : String(row.created_at),
    updated_at: row.updated_at === null || row.updated_at === undefined ? null : String(row.updated_at),
  };
}

function normalizeTag(row: TagRow): TagRow {
  return {
    id: Number(row.id),
    title: String(row.title ?? ""),
    description: String(row.description ?? ""),
    color: String(row.color ?? ""),
    parent: Number(row.parent) || 0,
    pinned: Number(row.pinned) || 0,
    created_at: row.created_at === null || row.created_at === undefined ? null : String(row.created_at),
    updated_at: row.updated_at === null || row.updated_at === undefined ? null : String(row.updated_at),
  };
}

function normalizeLink(row: LinkRow): LinkRow {
  return { item_id: Number(row.item_id), tag_id: Number(row.tag_id) };
}

/** Sort rows into a stable order so digests do not depend on SELECT order. */
export function normalizeSnapshot(snapshot: Snapshot): Snapshot {
  return {
    items: snapshot.items.map(normalizeItem).sort((a, b) => a.id - b.id),
    tags: snapshot.tags.map(normalizeTag).sort((a, b) => a.id - b.id),
    links: snapshot.links
      .map(normalizeLink)
      .sort((a, b) => a.item_id - b.item_id || a.tag_id - b.tag_id),
  };
}

/** Deterministic JSON used for parity checks (fixed key order, sorted rows). */
export function canonicalSnapshot(snapshot: Snapshot): string {
  const normalized = normalizeSnapshot(snapshot);
  return JSON.stringify({
    items: normalized.items.map((row) => [
      row.id,
      row.title,
      row.description,
      row.url,
      row.comments,
      row.image,
      row.created_at,
      row.updated_at,
    ]),
    tags: normalized.tags.map((row) => [
      row.id,
      row.title,
      row.description,
      row.color,
      row.parent,
      row.pinned,
      row.created_at,
      row.updated_at,
    ]),
    links: normalized.links.map((row) => [row.item_id, row.tag_id]),
  });
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function snapshotDigest(snapshot: Snapshot): Promise<string> {
  return sha256Hex(canonicalSnapshot(snapshot));
}
