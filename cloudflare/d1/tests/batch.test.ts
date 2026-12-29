import { describe, expect, test } from "bun:test";
import { loadCollection } from "../../../src/domain/collection.ts";
import {
  bulkInsertItemsD1,
  deleteBookmarksD1,
  insertItemD1,
  loadCollectionD1,
} from "../src/repository.ts";
import { canonicalSnapshot } from "../src/snapshot.ts";
import { D1_LIMITS } from "../src/sql-export.ts";
import { LocalD1Database } from "../scripts/lib/local-d1.ts";
import { applyMigrations, collectionToSnapshot, createBunFixture, createD1Fixture } from "./fixture.ts";

describe("D1 batch() transaction port", () => {
  test("a failing statement rolls back the whole batch", async () => {
    const { db, cleanup } = createD1Fixture();
    try {
      await expect(
        db.batch([
          db
            .prepare(
              "INSERT INTO items (title, description, url, comments, image, created_at) VALUES (?, '', ?, '', '', ?)",
            )
            .bind("Rollback me", "https://example.com/rollback", "2026-01-01 00:00:00"),
          db
            .prepare("INSERT INTO items_tags (item_id, tag_id) VALUES (last_insert_rowid(), ?)")
            .bind(9999),
        ]),
      ).rejects.toThrow(/FOREIGN KEY constraint failed/);
      const count = (
        db.raw.query("SELECT COUNT(*) AS c FROM items WHERE title = 'Rollback me'").get() as {
          c: number;
        }
      ).c;
      expect(count).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("last_insert_rowid() and json_each() link an item in one batch", async () => {
    const { db, cleanup } = createD1Fixture();
    try {
      const id = await insertItemD1(
        db,
        {
          title: "Batch item",
          description: "",
          url: "https://example.com/batch",
          comments: "",
          image: "",
          created_at: "2026-02-01 10:00:00",
        },
        [3, 8],
      );
      expect(id).toBe(106);
      const links = db.raw
        .query("SELECT tag_id FROM items_tags WHERE item_id = ? ORDER BY tag_id")
        .all(id) as { tag_id: number }[];
      expect(links.map((row) => row.tag_id)).toEqual([3, 8]);
      const seq = db.raw
        .query("SELECT seq FROM sqlite_sequence WHERE name = 'items'")
        .get() as { seq: number };
      expect(seq.seq).toBe(106);
    } finally {
      cleanup();
    }
  });

  test("json_each() handles lists larger than the 100-parameter limit", async () => {
    const { db, cleanup } = createD1Fixture();
    try {
      const ids = Array.from({ length: 150 }, (_, index) => index + 1);
      const placeholders = ids.map(() => "?").join(",");
      expect(() =>
        db
          .prepare(`SELECT COUNT(*) AS c FROM items WHERE id IN (${placeholders})`)
          .bind(...ids)
          .all(),
      ).toThrow(/too many SQL variables/);

      const result = await deleteBookmarksD1(db, { ids: [101, 102], dry_run: false });
      expect(result).toEqual({ dry_run: false, deleted: [101, 102], missing: [] });
      const remaining = (
        db.raw.query("SELECT COUNT(*) AS c FROM items").get() as { c: number }
      ).c;
      expect(remaining).toBe(3);
    } finally {
      cleanup();
    }
  });

  test("loadCollectionD1 matches the Bun loadCollection snapshot in one batch", async () => {
    const d1 = createD1Fixture();
    const bun = createBunFixture();
    try {
      const d1Collection = await loadCollectionD1(d1.db);
      const bunCollection = loadCollection(bun.db);
      expect(canonicalSnapshot(collectionToSnapshot(d1Collection))).toBe(
        canonicalSnapshot(collectionToSnapshot(bunCollection)),
      );
      expect(d1.db.batchCalls).toBe(1);
      expect(d1.db.statementCount).toBe(4);
    } finally {
      d1.cleanup();
      bun.cleanup();
    }
  });

  test("bulkInsertItemsD1 chunks batches and keeps each chunk atomic", async () => {
    const { db, cleanup } = createD1Fixture();
    try {
      const rows = Array.from({ length: 60 }, (_, index) => ({
        values: {
          title: `Bulk ${index}`,
          description: "",
          url: `https://example.com/bulk/${index}`,
          comments: "",
          image: "",
          created_at: "2026-02-01 10:00:00",
        },
        tagIds: [3],
      }));
      const ids = await bulkInsertItemsD1(db, rows, { chunkSize: 50 });
      expect(ids).toHaveLength(60);
      expect(new Set(ids).size).toBe(60);
      expect(db.batchCalls).toBe(2);

      const before = (db.raw.query("SELECT COUNT(*) AS c FROM items").get() as { c: number }).c;
      await expect(
        bulkInsertItemsD1(db, [
          {
            values: {
              title: "Good row",
              description: "",
              url: "https://example.com/good",
              comments: "",
              image: "",
            },
            tagIds: [3],
          },
          {
            values: {
              title: "Bad row",
              description: "",
              url: "https://example.com/bad",
              comments: "",
              image: "",
            },
            tagIds: [9999],
          },
        ]),
      ).rejects.toThrow(/FOREIGN KEY constraint failed/);
      const after = (db.raw.query("SELECT COUNT(*) AS c FROM items").get() as { c: number }).c;
      expect(after).toBe(before);
    } finally {
      cleanup();
    }
  });

  test("D1 limits are encoded once and match the platform documentation", () => {
    expect(D1_LIMITS.maxBoundParameters).toBe(100);
    expect(D1_LIMITS.maxRowBytes).toBe(2_000_000);
    expect(D1_LIMITS.maxSqlStatementBytes).toBe(100_000);
    expect(D1_LIMITS.maxLikePatternBytes).toBe(50);
    expect(D1_LIMITS.maxQueriesPerInvocationFree).toBe(50);
  });

  test("local adapter rejects undefined binds like D1", () => {
    const db = new LocalD1Database();
    try {
      applyMigrations(db);
      expect(() => db.prepare("SELECT ?").bind(undefined)).toThrow(/D1_TYPE_ERROR/);
    } finally {
      db.close();
    }
  });
});
