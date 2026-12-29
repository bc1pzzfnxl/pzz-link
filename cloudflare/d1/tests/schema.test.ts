import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LocalD1Database } from "../scripts/lib/local-d1.ts";
import { applyMigrations, createD1Fixture, MIGRATIONS_DIR, migrationFiles } from "./fixture.ts";

describe("D1 schema migrations", () => {
  test("0001 creates items, tags and items_tags only (no users)", () => {
    const db = new LocalD1Database();
    try {
      applyMigrations(db);
      const tables = (
        db.raw.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
          name: string;
        }[]
      ).map((row) => row.name);
      expect(tables).toContain("items");
      expect(tables).toContain("tags");
      expect(tables).toContain("items_tags");
      expect(tables).not.toContain("users");
      expect(tables).toContain("sqlite_sequence");
    } finally {
      db.close();
    }
  });

  test("columns match the Faved schema exactly", () => {
    const db = new LocalD1Database();
    try {
      applyMigrations(db);
      const columns = (table: string) =>
        (db.raw.query(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; pk: number }[]).map(
          (row) => `${row.name}:${row.type}:${row.notnull}:${row.pk}`,
        );
      expect(columns("items")).toEqual([
        "id:INTEGER:1:1",
        "title:TEXT:1:0",
        "description:TEXT:1:0",
        "url:TEXT:1:0",
        "comments:TEXT:1:0",
        "image:TEXT:1:0",
        "created_at:TEXT:0:0",
        "updated_at:TEXT:0:0",
      ]);
      expect(columns("tags")).toEqual([
        "id:INTEGER:1:1",
        "title:TEXT:1:0",
        "description:TEXT:1:0",
        "color:TEXT:1:0",
        "parent:INTEGER:1:0",
        "pinned:INTEGER:1:0",
        "created_at:TEXT:0:0",
        "updated_at:TEXT:0:0",
      ]);
      expect(columns("items_tags")).toEqual([
        "item_id:INTEGER:1:1",
        "tag_id:INTEGER:1:2",
      ]);
    } finally {
      db.close();
    }
  });

  test("tag uniqueness is case-insensitive per parent and indexes exist", () => {
    const { db, cleanup } = createD1Fixture();
    try {
      expect(() =>
        db.raw
          .query("INSERT INTO tags (title, description, color, parent, pinned) VALUES (?, '', 'gray', 0, 0)")
          .run("dev"),
      ).toThrow(/UNIQUE constraint failed/);
      const indexes = (
        db.raw.query("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name").all() as {
          name: string;
        }[]
      ).map((row) => row.name);
      expect(indexes).toContain("idx_tags_title_parent");
      expect(indexes).toContain("idx_items_tags_tag_item");
      expect(indexes).toContain("idx_tags_parent");
    } finally {
      cleanup();
    }
  });

  test("foreign keys are enforced and cascade on item delete", () => {
    const { db, cleanup } = createD1Fixture();
    try {
      expect(() =>
        db.raw.query("INSERT INTO items_tags (item_id, tag_id) VALUES (9999, 1)").run(),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(() =>
        db.raw.query("INSERT INTO items_tags (item_id, tag_id) VALUES (101, 9999)").run(),
      ).toThrow(/FOREIGN KEY constraint failed/);
      db.raw.query("DELETE FROM items WHERE id = 101").run();
      expect(
        (db.raw.query("SELECT COUNT(*) AS c FROM items_tags WHERE item_id = 101").get() as { c: number }).c,
      ).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("migrations are ordered, data-free and contain no transaction control", () => {
    const files = migrationFiles();
    expect(files).toEqual(["0001_schema.sql", "0002_indexes.sql"]);
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT|ROLLBACK)\b/im);
      expect(sql).not.toMatch(/\bINSERT\s+INTO\b/i);
      expect(sql).not.toMatch(/\bCREATE\s+TABLE\s+users\b/i);
    }
  });
});
