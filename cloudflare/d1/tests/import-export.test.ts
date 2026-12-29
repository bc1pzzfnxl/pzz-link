import { describe, expect, test } from "bun:test";
import { loadCollection } from "../../../src/domain/collection.ts";
import { buildSeedSql, D1_LIMITS } from "../src/sql-export.ts";
import {
  canonicalSnapshot,
  normalizeSnapshot,
  type Snapshot,
  snapshotCounts,
  snapshotDigest,
} from "../src/snapshot.ts";
import { LocalD1Database } from "../scripts/lib/local-d1.ts";
import { readSourceSnapshot } from "../scripts/lib/source-sqlite.ts";
import {
  applyMigrations,
  bunSnapshot,
  collectionToSnapshot,
  createBunFixture,
  createD1Fixture,
  SEED_SQL,
} from "./fixture.ts";

const SOURCE_DB = process.env.PZZ_LINK_SOURCE_DB ?? "";

function emptyD1WithMigrations(): LocalD1Database {
  const db = new LocalD1Database();
  applyMigrations(db);
  return db;
}

describe("SQLite -> D1 seed export", () => {
  test("round-trips the fixture snapshot exactly (412/103/420 shape)", async () => {
    const fixture = createBunFixture();
    const d1 = emptyD1WithMigrations();
    try {
      const source = bunSnapshot(fixture);
      const { sql, stats } = await buildSeedSql(source, {
        sourceLabel: "fixture",
        generatedAt: "2026-12-26T00:00:00Z",
      });
      expect(stats.counts).toEqual({ items: 5, tags: 10, links: 7 });
      expect(stats.statements).toBe(22);
      expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT)\b/im);
      expect(sql).not.toMatch(/CREATE\s+TABLE/i);
      expect(sql).not.toMatch(/INSERT\s+INTO\s+users/i);
      expect(sql.indexOf("INSERT INTO tags")).toBeLessThan(sql.indexOf("INSERT INTO items "));
      expect(sql.indexOf("INSERT INTO items ")).toBeLessThan(
        sql.indexOf("INSERT INTO items_tags"),
      );

      d1.applySql(sql);
      const after = await import("../src/repository.ts").then((module) =>
        module.loadCollectionD1(d1),
      );
      expect(canonicalSnapshot(collectionToSnapshot(after))).toBe(canonicalSnapshot(source));
      expect(await snapshotDigest(collectionToSnapshot(after))).toBe(stats.digest);
    } finally {
      fixture.cleanup();
      d1.close();
    }
  });

  test("escapes quotes, newlines, unicode and NULL timestamps", async () => {
    const snapshot: Snapshot = {
      tags: [
        {
          id: 1,
          title: "L'art & \"design\"",
          description: "ligne 1\nligne 2 — éàü 日本語",
          color: "gray",
          parent: 0,
          pinned: 0,
          created_at: null,
          updated_at: null,
        },
      ],
      items: [
        {
          id: 1,
          title: "It's a 'test'",
          description: "multi\nline\r\nwith, commas; and 'quotes'",
          url: "https://example.com/?q=it's&x=1",
          comments: "note\n\nsecond paragraph",
          image: "",
          created_at: "2026-01-01 00:00:00",
          updated_at: null,
        },
      ],
      links: [{ item_id: 1, tag_id: 1 }],
    };
    const { sql, stats } = await buildSeedSql(snapshot, { generatedAt: "fixed" });
    expect(stats.counts).toEqual({ items: 1, tags: 1, links: 1 });
    const d1 = emptyD1WithMigrations();
    try {
      d1.applySql(sql);
      const after = await import("../src/repository.ts").then((module) =>
        module.loadCollectionD1(d1),
      );
      expect(canonicalSnapshot(collectionToSnapshot(after))).toBe(canonicalSnapshot(snapshot));
    } finally {
      d1.close();
    }
  });

  test("rejects orphan links, duplicate tag titles, NUL bytes and oversized rows/statements", async () => {
    const base: Snapshot = {
      tags: [
        {
          id: 1,
          title: "T",
          description: "",
          color: "gray",
          parent: 0,
          pinned: 0,
          created_at: null,
          updated_at: null,
        },
      ],
      items: [
        {
          id: 1,
          title: "I",
          description: "",
          url: "https://example.com",
          comments: "",
          image: "",
          created_at: null,
          updated_at: null,
        },
      ],
      links: [{ item_id: 1, tag_id: 1 }],
    };
    await expect(
      buildSeedSql({ ...base, links: [{ item_id: 1, tag_id: 999 }] }),
    ).rejects.toThrow(/missing tag/);
    await expect(
      buildSeedSql({
        ...base,
        tags: [...base.tags, { ...base.tags[0]!, id: 2, title: "t" }],
      }),
    ).rejects.toThrow(/Duplicate tag title/);
    await expect(
      buildSeedSql({
        ...base,
        items: [{ ...base.items[0]!, title: "bad\u0000title" }],
      }),
    ).rejects.toThrow(/NUL byte/);

    const huge = "x".repeat(D1_LIMITS.maxRowBytes + 1);
    await expect(
      buildSeedSql({ ...base, items: [{ ...base.items[0]!, description: huge }] }),
    ).rejects.toThrow(/row limit/);

    const longStatement = "y".repeat(D1_LIMITS.maxSqlStatementBytes);
    await expect(
      buildSeedSql({ ...base, items: [{ ...base.items[0]!, description: longStatement }] }),
    ).rejects.toThrow(/statement limit/);
  });

  test("source reader omits users and preserves all bookmark rows", async () => {
    const fixture = createBunFixture();
    try {
      fixture.db
        .query("INSERT INTO users (username, password_hash) VALUES (?, ?)")
        .run("fixture-user", "not-a-real-hash");
      const audit = readSourceSnapshot(fixture.dbPath);
      expect(audit.integrity).toBe("ok");
      expect(audit.foreignKeyViolations).toBe(0);
      expect(audit.usersRows).toBe(1);
      expect(audit.tables).toContain("users");
      expect(canonicalSnapshot(audit.snapshot)).toBe(canonicalSnapshot(bunSnapshot(fixture)));

      const { sql, stats } = await buildSeedSql(audit.snapshot, {
        sourceLabel: "fixture-db",
        generatedAt: "fixed",
      });
      expect(stats.usersOmitted).toBe(true);
      const d1 = emptyD1WithMigrations();
      try {
        d1.applySql(sql);
        const tables = (
          d1.raw.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
            name: string;
          }[]
        ).map((row) => row.name);
        expect(tables).not.toContain("users");
        const after = await import("../src/repository.ts").then((module) =>
          module.loadCollectionD1(d1),
        );
        expect(canonicalSnapshot(collectionToSnapshot(after))).toBe(
          canonicalSnapshot(audit.snapshot),
        );
      } finally {
        d1.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

  test("real source database parity (412 items / 103 tags / 420 links)", async () => {
    if (!SOURCE_DB) {
      console.log("PZZ_LINK_SOURCE_DB not set; skipping real-data parity test");
      return;
    }
    const audit = readSourceSnapshot(SOURCE_DB);
    expect(audit.integrity).toBe("ok");
    expect(audit.foreignKeyViolations).toBe(0);
    expect(snapshotCounts(audit.snapshot)).toEqual({ items: 412, tags: 103, links: 420 });
    expect(audit.usersRows).toBe(3);

    const { sql, stats } = await buildSeedSql(audit.snapshot, {
      sourceLabel: "pzz-link.db",
      generatedAt: "fixed",
    });
    expect(stats.counts).toEqual({ items: 412, tags: 103, links: 420 });
    expect(stats.usersOmitted).toBe(true);

    const d1 = emptyD1WithMigrations();
    try {
      d1.applySql(sql);
      const after = await import("../src/repository.ts").then((module) =>
        module.loadCollectionD1(d1),
      );
      const afterSnapshot = collectionToSnapshot(after);
      expect(canonicalSnapshot(afterSnapshot)).toBe(canonicalSnapshot(audit.snapshot));
      expect(await snapshotDigest(afterSnapshot)).toBe(stats.digest);

      // Full derived collection parity against the Bun domain on the source DB.
      const { Database } = await import("bun:sqlite");
      const sourceDb = new Database(SOURCE_DB, { readonly: true });
      try {
        const bunCollection = loadCollection(sourceDb);
        expect(canonicalSnapshot(collectionToSnapshot(bunCollection))).toBe(
          canonicalSnapshot(afterSnapshot),
        );
        expect(after.items.length).toBe(412);
        expect(after.tags.size).toBe(103);
        expect(after.items.reduce((sum, item) => sum + item.tags.length, 0)).toBe(420);
      } finally {
        sourceDb.close();
      }
    } finally {
      d1.close();
    }
  });
});
