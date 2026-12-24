import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initBookmarkDatabase } from "../scripts/init-db.ts";
import { assertBookmarkSchema, loadCollection } from "../src/domain/collection.ts";
import { openDatabases } from "../src/server.ts";
import { makeConfig } from "./helpers.ts";

describe("db:init", () => {
  test("creates a parent directory and empty Faved-compatible database", () => {
    const dir = mkdtempSync(join(tmpdir(), "pzz-link-init-"));
    try {
      const dbPath = join(dir, "nested", "data", "faved.db");
      const created = initBookmarkDatabase(dbPath);
      expect(created).toBe(dbPath);
      expect(existsSync(dbPath)).toBe(true);

      const dbs = openDatabases(makeConfig(dir, { dbPath }));
      try {
        expect(dbs.writer).toBeNull();
        expect(
          (dbs.reader.query("PRAGMA query_only").get() as { query_only: number }).query_only,
        ).toBe(1);
        assertBookmarkSchema(dbs.reader);
        const collection = loadCollection(dbs.reader);
        expect(collection.items).toEqual([]);
        expect(collection.tags.size).toBe(0);
      } finally {
        dbs.reader.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses to overwrite an existing database", () => {
    const dir = mkdtempSync(join(tmpdir(), "pzz-link-init-"));
    try {
      const dbPath = join(dir, "faved.db");
      initBookmarkDatabase(dbPath);
      expect(() => initBookmarkDatabase(dbPath)).toThrow(/already exists/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
