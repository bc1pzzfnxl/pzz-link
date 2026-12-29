import { Database } from "bun:sqlite";
import type { D1Database, D1PreparedStatement, D1Result } from "../types.ts";

/**
 * D1 test double backed by an in-memory bun:sqlite database.
 * Implements only the subset of the D1 API used by cloudflare/mcp: prepare,
 * bind, first, all, run, batch (transactional) and exec.
 */

type SqlValue = string | number | null | Uint8Array;

function normalize(value: unknown): SqlValue {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null || typeof value === "string" || typeof value === "number") return value;
  if (value instanceof Uint8Array) return value;
  return String(value);
}

export class MockD1Statement implements D1PreparedStatement {
  readonly sql: string;
  readonly params: SqlValue[];

  constructor(
    private readonly database: Database,
    sql: string,
    params: SqlValue[] = [],
  ) {
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new MockD1Statement(this.database, this.sql, values.map(normalize));
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const row = this.database.query(this.sql).get(...this.params) as Record<string, unknown> | null;
    if (!row) return null;
    if (colName) return (row[colName] ?? null) as T;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const rows = this.database.query(this.sql).all(...this.params) as T[];
    return {
      results: rows,
      success: true,
      meta: { duration: 0, changes: 0, rows_read: rows.length, rows_written: 0 },
    };
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const result = this.database.query(this.sql).run(...this.params);
    return {
      results: [],
      success: true,
      meta: {
        duration: 0,
        changes: Number(result.changes ?? 0),
        last_row_id: Number(result.lastInsertRowid ?? 0),
      },
    };
  }

  /** Execute inside a batch: SELECT-like statements return rows, others return meta. */
  executeInBatch(): D1Result<unknown> {
    if (/^\s*(select|pragma|with|explain)\b/i.test(this.sql)) {
      const rows = this.database.query(this.sql).all(...this.params) as unknown[];
      return {
        results: rows,
        success: true,
        meta: { duration: 0, changes: 0, rows_read: rows.length, rows_written: 0 },
      };
    }
    const result = this.database.query(this.sql).run(...this.params);
    return {
      results: [],
      success: true,
      meta: {
        duration: 0,
        changes: Number(result.changes ?? 0),
        last_row_id: Number(result.lastInsertRowid ?? 0),
      },
    };
  }
}

export class MockD1Database implements D1Database {
  constructor(private readonly database: Database) {}

  prepare(query: string): D1PreparedStatement {
    return new MockD1Statement(this.database, query);
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    this.database.exec("BEGIN");
    try {
      const results: D1Result<T>[] = [];
      for (const statement of statements) {
        if (!(statement instanceof MockD1Statement)) {
          throw new Error("MockD1Database.batch only accepts statements created by this mock");
        }
        results.push(statement.executeInBatch() as D1Result<T>);
      }
      this.database.exec("COMMIT");
      return results;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(query: string): Promise<{ count: number; duration: number }> {
    this.database.exec(query);
    return { count: 1, duration: 0 };
  }
}

/** Same schema as tests/helpers.ts (Faved schema) plus the unique tag index. */
export const SCHEMA = `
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
  PRIMARY KEY(item_id, tag_id),
  FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE,
  FOREIGN KEY(tag_id) REFERENCES tags(id) ON DELETE CASCADE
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

/** Same seed data as tests/helpers.ts so parity assertions are comparable. */
export const SEED = `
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

export type MockD1 = {
  db: D1Database;
  sqlite: Database;
  close: () => void;
};

export function createMockD1(options: { seed?: boolean } = {}): MockD1 {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(SCHEMA);
  if (options.seed ?? true) sqlite.exec(SEED);
  return {
    db: new MockD1Database(sqlite),
    sqlite,
    close: () => sqlite.close(),
  };
}
