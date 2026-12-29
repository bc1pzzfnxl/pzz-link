import type { ItemRow, TagRow } from "../../../src/domain/types.ts";
import {
  canonicalSnapshot,
  normalizeSnapshot,
  type Snapshot,
  sha256Hex,
  snapshotCounts,
  type SnapshotCounts,
} from "./snapshot.ts";

/** D1 platform limits that shape generated SQL and runtime batches. */
export const D1_LIMITS = {
  maxBoundParameters: 100,
  maxRowBytes: 2_000_000,
  maxSqlStatementBytes: 100_000,
  maxLikePatternBytes: 50,
  maxDatabaseBytesFree: 500 * 1024 * 1024,
  maxRowsReadPerDayFree: 5_000_000,
  maxRowsWrittenPerDayFree: 100_000,
  maxQueriesPerInvocationFree: 50,
  maxQueryDurationMs: 30_000,
} as const;

export type SqlExportStats = {
  counts: SnapshotCounts;
  statements: number;
  sqlBytes: number;
  maxStatementBytes: number;
  maxRowBytes: number;
  maxRowTable: "items" | "tags" | "items_tags";
  maxRowId: number;
  digest: string;
  usersOmitted: true;
};

export type SqlExportResult = { sql: string; stats: SqlExportStats };

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function assertNoNul(value: string, context: string): void {
  if (value.includes("\u0000")) {
    throw new Error(`${context} contains a NUL byte; D1 SQL import cannot represent it safely`);
  }
}

/** SQLite string literal with doubled single quotes. */
export function sqlLiteral(value: string | number | null): string {
  if (value === null) return "NULL";
  if (typeof(value) === "number") {
    if (!Number.isFinite(value)) throw new Error(`Non-finite number in SQL export: ${value}`);
    return String(value);
  }
  assertNoNul(value, "SQL string");
  return `'${value.replaceAll("'", "''")}'`;
}

function itemRowBytes(row: ItemRow): number {
  return (
    byteLength(String(row.id)) +
    byteLength(row.title) +
    byteLength(row.description) +
    byteLength(row.url) +
    byteLength(row.comments) +
    byteLength(row.image) +
    byteLength(row.created_at ?? "") +
    byteLength(row.updated_at ?? "")
  );
}

function tagRowBytes(row: TagRow): number {
  return (
    byteLength(String(row.id)) +
    byteLength(row.title) +
    byteLength(row.description) +
    byteLength(row.color) +
    byteLength(String(row.parent)) +
    byteLength(String(row.pinned)) +
    byteLength(row.created_at ?? "") +
    byteLength(row.updated_at ?? "")
  );
}

function validateSnapshot(snapshot: Snapshot): void {
  const itemIds = new Set<number>();
  for (const item of snapshot.items) {
    if (!Number.isInteger(item.id) || item.id <= 0) throw new Error(`Invalid item id: ${item.id}`);
    if (itemIds.has(item.id)) throw new Error(`Duplicate item id: ${item.id}`);
    itemIds.add(item.id);
    for (const [field, value] of Object.entries(item)) {
      if (typeof value === "string") assertNoNul(value, `items.${field} (id ${item.id})`);
    }
  }
  const tagIds = new Set<number>();
  const tagKeys = new Set<string>();
  for (const tag of snapshot.tags) {
    if (!Number.isInteger(tag.id) || tag.id <= 0) throw new Error(`Invalid tag id: ${tag.id}`);
    if (tagIds.has(tag.id)) throw new Error(`Duplicate tag id: ${tag.id}`);
    tagIds.add(tag.id);
    for (const [field, value] of Object.entries(tag)) {
      if (typeof value === "string") assertNoNul(value, `tags.${field} (id ${tag.id})`);
    }
    const key = `${tag.title.toLowerCase()}\u0000${tag.parent}`;
    if (tagKeys.has(key)) {
      throw new Error(`Duplicate tag title under the same parent: ${tag.title} (parent ${tag.parent})`);
    }
    tagKeys.add(key);
  }
  for (const tag of snapshot.tags) {
    if (tag.parent !== 0 && !tagIds.has(tag.parent)) {
      throw new Error(`Tag ${tag.id} references missing parent ${tag.parent}`);
    }
  }
  const linkKeys = new Set<string>();
  for (const link of snapshot.links) {
    if (!itemIds.has(link.item_id)) throw new Error(`items_tags references missing item ${link.item_id}`);
    if (!tagIds.has(link.tag_id)) throw new Error(`items_tags references missing tag ${link.tag_id}`);
    const key = `${link.item_id}:${link.tag_id}`;
    if (linkKeys.has(key)) throw new Error(`Duplicate items_tags link ${key}`);
    linkKeys.add(key);
  }
}

function insertStatement(table: string, columns: string[], values: (string | number | null)[]): string {
  return `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${values.map(sqlLiteral).join(", ")});`;
}

/**
 * Build a D1-importable SQL seed for the three bookmark tables.
 *
 * - No BEGIN/COMMIT (D1 rejects transaction control statements).
 * - No schema statements: migrations own the schema.
 * - No `users` table, no password hashes.
 * - One INSERT per row so no statement approaches the 100 KB limit.
 * - Order: tags -> items -> items_tags (D1 enforces foreign keys).
 */
export async function buildSeedSql(
  snapshot: Snapshot,
  options: { sourceLabel?: string; generatedAt?: string } = {},
): Promise<SqlExportResult> {
  validateSnapshot(snapshot);
  const normalized = normalizeSnapshot(snapshot);
  const counts = snapshotCounts(normalized);
  const digest = await sha256Hex(canonicalSnapshot(normalized));

  let maxRowBytes = 0;
  let maxRowTable: SqlExportStats["maxRowTable"] = "items";
  let maxRowId = 0;
  for (const row of normalized.items) {
    const bytes = itemRowBytes(row);
    if (bytes > maxRowBytes) {
      maxRowBytes = bytes;
      maxRowTable = "items";
      maxRowId = row.id;
    }
  }
  for (const row of normalized.tags) {
    const bytes = tagRowBytes(row);
    if (bytes > maxRowBytes) {
      maxRowBytes = bytes;
      maxRowTable = "tags";
      maxRowId = row.id;
    }
  }
  for (const row of normalized.links) {
    const bytes = byteLength(String(row.item_id)) + byteLength(String(row.tag_id));
    if (bytes > maxRowBytes) {
      maxRowBytes = bytes;
      maxRowTable = "items_tags";
      maxRowId = row.item_id;
    }
  }
  if (maxRowBytes > D1_LIMITS.maxRowBytes) {
    throw new Error(
      `Row ${maxRowTable}/${maxRowId} is ${maxRowBytes} bytes, above D1's ${D1_LIMITS.maxRowBytes}-byte row limit`,
    );
  }

  const statements: string[] = [];
  const tagColumns = [
    "id",
    "title",
    "description",
    "color",
    "parent",
    "pinned",
    "created_at",
    "updated_at",
  ];
  for (const tag of normalized.tags) {
    statements.push(
      insertStatement("tags", tagColumns, [
        tag.id,
        tag.title,
        tag.description,
        tag.color,
        tag.parent,
        tag.pinned,
        tag.created_at,
        tag.updated_at,
      ]),
    );
  }
  const itemColumns = [
    "id",
    "title",
    "description",
    "url",
    "comments",
    "image",
    "created_at",
    "updated_at",
  ];
  for (const item of normalized.items) {
    statements.push(
      insertStatement("items", itemColumns, [
        item.id,
        item.title,
        item.description,
        item.url,
        item.comments,
        item.image,
        item.created_at,
        item.updated_at,
      ]),
    );
  }
  for (const link of normalized.links) {
    statements.push(insertStatement("items_tags", ["item_id", "tag_id"], [link.item_id, link.tag_id]));
  }

  let maxStatementBytes = 0;
  for (const statement of statements) {
    const bytes = byteLength(statement);
    if (bytes > maxStatementBytes) maxStatementBytes = bytes;
    if (bytes > D1_LIMITS.maxSqlStatementBytes) {
      throw new Error(
        `Generated statement is ${bytes} bytes, above D1's ${D1_LIMITS.maxSqlStatementBytes}-byte statement limit`,
      );
    }
  }

  const header = [
    "-- pzz-link D1 seed (data only; apply migrations 0001/0002 first).",
    `-- source: ${options.sourceLabel ?? "pzz-link SQLite"}`,
    `-- generated_at: ${options.generatedAt ?? new Date().toISOString()}`,
    `-- counts: items=${counts.items} tags=${counts.tags} items_tags=${counts.links} users=omitted`,
    `-- canonical_sha256: ${digest}`,
    "-- order: tags -> items -> items_tags (D1 enforces foreign keys).",
    "-- No BEGIN/COMMIT: D1 rejects explicit transaction control statements.",
    "",
  ].join("\n");
  const sql = `${header}${statements.join("\n")}\n`;
  return {
    sql,
    stats: {
      counts,
      statements: statements.length,
      sqlBytes: byteLength(sql),
      maxStatementBytes,
      maxRowBytes,
      maxRowTable,
      maxRowId,
      digest,
      usersOmitted: true,
    },
  };
}
