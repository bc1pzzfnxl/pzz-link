import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Collection } from "../../../src/domain/types.ts";
import { loadCollection } from "../../../src/domain/collection.ts";
import { createFixture, type Fixture } from "../../../tests/helpers.ts";
import type { Snapshot } from "../src/snapshot.ts";
import { LocalD1Database } from "../scripts/lib/local-d1.ts";

export const MIGRATIONS_DIR = join(import.meta.dir, "..", "migrations");

/** Same synthetic seed as tests/helpers.ts, without the legacy users table. */
export const SEED_SQL = `
INSERT INTO tags (id, title, description, color, parent, pinned, created_at) VALUES
  (1, 'Dev', 'Development topics', 'gray', 0, 1, '2026-01-01 00:00:00'),
  (2, 'Tooling', '', 'green', 1, 0, '2026-01-01 00:00:00'),
  (3, 'DB', 'Databases', 'yellow', 2, 0, '2026-01-01 00:00:00'),
  (4, 'Local Dev', '', 'gray', 2, 0, '2026-01-01 00:00:00'),
  (5, 'Design', '', 'gray', 0, 0, '2026-01-01 00:00:00'),
  (6, 'Font', '', 'aqua', 5, 0, '2026-01-01 00:00:00'),
  (7, 'AI', '', 'red', 0, 0, '2026-01-01 00:00:00'),
  (8, 'Agents', '', 'gray', 7, 0, '2026-01-01 00:00:00'),
  (9, 'Empty', '', 'gray', 0, 0, '2026-01-01 00:00:00'),
  (10, 'DB', '', 'gray', 0, 0, '2026-01-01 00:00:00');
INSERT INTO items (id, title, description, url, comments, image, created_at, updated_at) VALUES
  (101, 'TypeScript SQL', 'Typed SQL for TypeScript.', 'https://sqltype.example/?utm_source=x&b=2&a=1#frag', 'first note', 'https://example.com/a.png', '2026-01-02 10:00:00', NULL),
  (102, 'Design Font', 'A pixel monospace font.', 'https://example.com/font', '', '', '2026-01-03 10:00:00', NULL),
  (103, 'Duplicate URL', 'Same URL with other tracking.', 'https://sqltype.example/?b=2&a=1#other', '', 'https://example.com/b.png', '2026-01-04 10:00:00', NULL),
  (104, 'Untagged item', '', 'https://untagged.example/', '', '', '2026-01-05 10:00:00', NULL),
  (105, 'AI Agents guide', 'Guide for Agents and local dev.', 'https://github.com/example/agents', 'read me', '', '2026-01-06 10:00:00', '2026-01-07 10:00:00');
INSERT INTO items_tags (item_id, tag_id) VALUES
  (101, 3), (101, 8),
  (102, 6),
  (103, 10),
  (105, 8), (105, 3), (105, 4);
`;

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

export function applyMigrations(db: LocalD1Database): void {
  for (const name of migrationFiles()) {
    db.applySql(readFileSync(join(MIGRATIONS_DIR, name), "utf8"));
  }
}

export type D1Fixture = { db: LocalD1Database; cleanup: () => void };

export function createD1Fixture(seed = true): D1Fixture {
  const db = new LocalD1Database();
  applyMigrations(db);
  if (seed) db.applySql(SEED_SQL);
  return {
    db,
    cleanup: () => {
      try {
        db.close();
      } catch {
        // already closed
      }
    },
  };
}

export type BunFixture = Fixture;

export function createBunFixture(): BunFixture {
  return createFixture();
}

export function collectionToSnapshot(collection: Collection): Snapshot {
  return {
    items: collection.items.map(({ tags: _tags, ...row }) => row),
    tags: [...collection.tags.values()],
    links: collection.items.flatMap((item) =>
      item.tags.map((tagId) => ({ item_id: item.id, tag_id: tagId })),
    ),
  };
}

export function bunSnapshot(fixture: BunFixture): Snapshot {
  return collectionToSnapshot(loadCollection(fixture.db));
}
