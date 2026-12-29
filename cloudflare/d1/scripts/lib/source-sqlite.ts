/**
 * Read a Faved/pzz-link SQLite database read-only and return the three
 * bookmark tables as a Snapshot. CLI/test only (uses bun:sqlite); never
 * imported by Worker code.
 */
import { Database } from "bun:sqlite";
import type { ItemRow, TagRow } from "../../../../src/domain/types.ts";
import type { LinkRow, Snapshot } from "../../src/snapshot.ts";

export type SourceAudit = {
  snapshot: Snapshot;
  usersRows: number;
  integrity: string;
  foreignKeyViolations: number;
  tables: string[];
  fileBytes: number;
};

export function readSourceSnapshot(dbPath: string): SourceAudit {
  const db = new Database(dbPath, { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec("PRAGMA query_only = ON;");
    const tables = (
      db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    for (const required of ["items", "tags", "items_tags"]) {
      if (!tables.includes(required)) {
        throw new Error(`Source database is missing table "${required}"`);
      }
    }
    const items = db
      .query(
        "SELECT id, title, description, url, comments, image, created_at, updated_at FROM items ORDER BY id",
      )
      .all() as ItemRow[];
    const tags = db
      .query(
        "SELECT id, title, description, color, parent, pinned, created_at, updated_at FROM tags ORDER BY id",
      )
      .all() as TagRow[];
    const links = db
      .query("SELECT item_id, tag_id FROM items_tags ORDER BY item_id, tag_id")
      .all() as LinkRow[];
    const integrity = (
      db.query("PRAGMA integrity_check").get() as { integrity_check?: string } | null
    )?.integrity_check ?? "unknown";
    const foreignKeyViolations = (
      db.query("PRAGMA foreign_key_check").all() as unknown[]
    ).length;
    const usersRows = tables.includes("users")
      ? Number((db.query("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count)
      : 0;
    return {
      snapshot: { items, tags, links },
      usersRows,
      integrity,
      foreignKeyViolations,
      tables,
      fileBytes: Number(
        (db.query("PRAGMA page_count").get() as { page_count: number }).page_count,
      ) * Number((db.query("PRAGMA page_size").get() as { page_size: number }).page_size),
    };
  } finally {
    db.close();
  }
}
