#!/usr/bin/env bun
/**
 * Create an empty bookmark SQLite database with the Faved-compatible schema.
 *
 * Usage:
 *   bun run db:init [path]
 *
 * The path defaults to PZZ_LINK_DB_PATH (from the environment or .env via
 * Bun) or ./data/faved.db. An existing database file is never overwritten.
 */
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { assertBookmarkSchema } from "../src/domain/collection.ts";

const SCHEMA_SQL = `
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
  PRIMARY KEY (item_id, tag_id),
  FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
  FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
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
CREATE UNIQUE INDEX idx_tags_title_parent ON tags(title COLLATE NOCASE ASC, parent ASC);
`;

export function initBookmarkDatabase(dbPath: string): string {
  const resolved = resolve(dbPath);
  if (existsSync(resolved)) {
    throw new Error(`Database already exists at ${resolved}; refusing to overwrite it.`);
  }
  mkdirSync(dirname(resolved), { recursive: true });
  const db = new Database(resolved);
  try {
    db.exec(SCHEMA_SQL);
    assertBookmarkSchema(db);
    const check = db.query("PRAGMA integrity_check").get() as { integrity_check?: string };
    if (check.integrity_check !== "ok") {
      throw new Error(`SQLite integrity check failed: ${check.integrity_check ?? "unknown"}`);
    }
  } finally {
    db.close();
  }
  return resolved;
}

function main(): void {
  const dbPath = process.argv[2] || process.env.PZZ_LINK_DB_PATH?.trim() || "./data/faved.db";
  const created = initBookmarkDatabase(dbPath);
  console.log(`Created empty bookmark database (Faved-compatible schema): ${created}`);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`pzz-link db:init: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
