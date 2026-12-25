import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppConfig } from "../src/config.ts";

export const TEST_TOKEN = "test-token-0123456789";

const SCHEMA = `
CREATE TABLE items (
  id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  url TEXT NOT NULL,
  comments TEXT NOT NULL,
  image TEXT NOT NULL,
  created_at TEXT DEFAULT(NULL),
  updated_at TEXT DEFAULT(NULL)
);
CREATE TABLE items_tags (
  item_id INTEGER NOT NULL,
  tag_id INTEGER NOT NULL,
  PRIMARY KEY(item_id, tag_id)
  FOREIGN KEY(item_id) REFERENCES items(id)
  ON DELETE CASCADE
  FOREIGN KEY(tag_id) REFERENCES tags(id)
  ON DELETE CASCADE
);
CREATE TABLE tags (
  id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  color TEXT NOT NULL,
  parent INTEGER NOT NULL DEFAULT(0),
  pinned INTEGER NOT NULL DEFAULT(0),
  created_at TEXT DEFAULT(NULL),
  updated_at TEXT DEFAULT(NULL)
);
CREATE TABLE users (
  id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT DEFAULT(NULL),
  updated_at TEXT DEFAULT(NULL),
  role TEXT NOT NULL DEFAULT 'owner'
);
CREATE UNIQUE INDEX "idx_tags_title_parent" ON tags(title COLLATE NOCASE ASC, parent ASC);
`;

const SEED_TAGS = `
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
`;

const SEED_ITEMS = `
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

export type Fixture = {
  db: Database;
  dbPath: string;
  dir: string;
  config: AppConfig;
  cleanup: () => void;
};

export function makeConfig(dir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    dbPath: join(dir, "faved.db"),
    imageDir: join(dir, "img"),
    publicDir: join(import.meta.dir, "..", "public"),
    uiHost: "127.0.0.1",
    uiPort: 0,
    mcpEnabled: true,
    mcpHost: "127.0.0.1",
    mcpPort: 0,
    mcpToken: TEST_TOKEN,
    mcpPublicEnabled: false,
    mcpPublicHost: "127.0.0.1",
    mcpPublicPort: 8091,
    writeEnabled: true,
    allowLocalPaths: false,
    timeoutMs: 2000,
    maxImageBytes: 2 * 1024 * 1024,
    maxPageBytes: 2 * 1024 * 1024,
    siteName: "pzz-link",
    siteUrl: "http://localhost:8080",
    version: "1.0.0-test",
    ...overrides,
  };
}

export function createFixture(overrides: Partial<AppConfig> = {}): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "pzz-link-test-"));
  const dbPath = join(dir, "faved.db");
  const db = new Database(dbPath);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);
  db.exec(SEED_TAGS);
  db.exec(SEED_ITEMS);
  const config = makeConfig(dir, overrides);
  return {
    db,
    dbPath,
    dir,
    config,
    cleanup: () => {
      try {
        db.close();
      } catch {
        // already closed
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function openReader(dbPath: string): Database {
  const reader = new Database(dbPath, { readonly: true });
  reader.exec("PRAGMA busy_timeout = 5000;");
  reader.exec("PRAGMA query_only = ON;");
  return reader;
}
