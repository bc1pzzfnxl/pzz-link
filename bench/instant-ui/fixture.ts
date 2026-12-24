import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  PRIMARY KEY (item_id, tag_id)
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

const ROOTS = ["Dev", "Design", "Reading", "Tools", "AI", "Home", "Travel", "Money"];
const CHILDREN = [
  ["Databases", "Browsers", "TypeScript", "Rust", "Linux"],
  ["Typography", "CSS", "Motion", "Color", "Layout"],
  ["Papers", "Essays", "Books", "Notes", "Archive"],
  ["Editors", "Terminals", "Git", "Testing", "Debugging"],
  ["Models", "Agents", "Prompts", "Evaluation", "Safety"],
  ["Kitchen", "Garden", "Repairs", "Furniture", "Cleaning"],
  ["Flights", "Hotels", "Maps", "Food", "Photo"],
  ["Index Funds", "Budget", "Tax", "Savings", "Pension"],
];

const WORDS = [
  "sqlite",
  "typescript",
  "bun",
  "database",
  "design",
  "font",
  "agent",
  "search",
  "browser",
  "layout",
  "server",
  "rendering",
  "cache",
  "performance",
  "css",
  "http",
  "motion",
  "testing",
  "bookmark",
  "folder",
  "travel",
  "kitchen",
  "money",
  "paper",
];

export type Fixture = {
  dir: string;
  dbPath: string;
  cleanup: () => void;
};

/** Deterministic 2,000-bookmark / 48-tag database for the locked proof. */
export function createFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "pzz-link-instant-ui-"));
  const dbPath = join(dir, "faved.db");
  const db = new Database(dbPath);
  try {
    db.exec(SCHEMA);
    const seed = db.transaction(() => {
      const insertTag = db.query(
        "INSERT INTO tags (title, description, color, parent, pinned, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      );
      const rootIds: number[] = [];
      for (const [index, title] of ROOTS.entries()) {
        rootIds.push(
          Number(
            insertTag.run(
              title,
              `${title} bookmarks`,
              "gray",
              0,
              index < 2 ? 1 : 0,
              "2026-01-01 00:00:00",
            ).lastInsertRowid,
          ),
        );
      }
      for (const [rootIndex, children] of CHILDREN.entries()) {
        for (const title of children) {
          insertTag.run(
            title,
            `${title} bookmarks`,
            "gray",
            rootIds[rootIndex] as number,
            0,
            "2026-01-01 00:00:00",
          );
        }
      }
      const insertItem = db.query(
        "INSERT INTO items (title, description, url, comments, image, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      const insertLink = db.query(
        "INSERT OR IGNORE INTO items_tags (item_id, tag_id) VALUES (?, ?)",
      );
      for (let i = 1; i <= 2000; i++) {
        const w1 = WORDS[i % WORDS.length] as string;
        const w2 = WORDS[(i * 7 + 3) % WORDS.length] as string;
        const w3 = WORDS[(i * 3 + 5) % WORDS.length] as string;
        const id = Number(
          insertItem.run(
            `${w1} ${w2} guide ${i}`,
            `A practical reference about ${w1} and ${w2}, with notes on ${w3} and implementation details.`,
            `https://example${i % 97}.test/${w1}/${i}`,
            i % 5 === 0 ? `Personal note about ${w2} item ${i}` : "",
            "",
            "2026-01-02 10:00:00",
            null,
          ).lastInsertRowid,
        );
        if (i % 11 !== 0) {
          const tagIds = new Set<number>();
          tagIds.add(1 + ((i * 3) % 48));
          tagIds.add(1 + ((i * 7 + 5) % 48));
          if (i % 4 === 0) tagIds.add(1 + (i % 8));
          for (const tagId of tagIds) insertLink.run(id, tagId);
        } else if (i % 3 === 0) {
          // Keep a small untagged slice so /?untagged=1 is exercised too.
          insertLink.run(id, 1 + (i % 48));
        }
      }
    });
    seed();
  } finally {
    db.close();
  }
  return { dir, dbPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
