-- 0001_schema.sql — pzz-link bookmark schema for Cloudflare D1.
--
-- Faved-compatible tables: items, tags, items_tags.
-- The legacy `users` table is intentionally NOT created: Cloudflare Access /
-- Worker secrets replace local accounts, and no password hashes belong in D1.
--
-- D1 enforces foreign keys on every query (equivalent to PRAGMA foreign_keys=ON).
-- Import order must therefore be: tags -> items -> items_tags.
-- Do not add BEGIN/COMMIT here: D1 rejects explicit transaction control.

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

CREATE TABLE items_tags (
  item_id INTEGER NOT NULL,
  tag_id INTEGER NOT NULL,
  PRIMARY KEY (item_id, tag_id),
  FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE,
  FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX idx_tags_title_parent ON tags(title COLLATE NOCASE ASC, parent ASC);
