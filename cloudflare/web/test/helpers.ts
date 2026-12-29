import { Database } from "bun:sqlite";
import { createWebApp } from "../src/app.tsx";
import { type CacheLike, MemoryCache, NoopCache } from "../src/cache.ts";
import type { Env } from "../src/env.ts";
import type { HostResolver } from "../src/ssrf.ts";
import type {
  D1DatabaseLike,
  D1PreparedStatement,
  D1Result,
  ExecutionContextLike,
  R2BucketLike,
  R2HttpMetadata,
  R2ObjectLike,
} from "../src/types.ts";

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
CREATE UNIQUE INDEX idx_tags_title_parent ON tags(title COLLATE NOCASE ASC, parent ASC);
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

type Binding = string | number | bigint | null | Uint8Array;

function asBindings(args: unknown[]): Binding[] {
  return args as Binding[];
}

function fnvHex(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

async function bytesOf(value: unknown): Promise<Uint8Array> {
  if (value === null || value === undefined) return new Uint8Array();
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView;
    return new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
  }
  if (value instanceof ReadableStream) {
    return new Uint8Array(await new Response(value).arrayBuffer());
  }
  return new Uint8Array();
}

export class FakeStatement implements D1PreparedStatement {
  constructor(
    private readonly db: FakeD1,
    private readonly sql: string,
    private readonly args: unknown[] = [],
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new FakeStatement(this.db, this.sql, values);
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    this.db.record(this.sql, this.args);
    const row = this.db.sqlite.query(this.sql).get(...asBindings(this.args)) as Record<
      string,
      unknown
    > | null;
    if (!row) return null;
    if (column !== undefined) return row[column] as T;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    this.db.record(this.sql, this.args);
    const rows = this.db.sqlite.query(this.sql).all(...asBindings(this.args)) as T[];
    this.db.rowsReturned += rows.length;
    return { results: rows, success: true, meta: { duration: 0 } };
  }

  async run(): Promise<D1Result> {
    this.db.record(this.sql, this.args);
    const info = this.db.sqlite.query(this.sql).run(...asBindings(this.args));
    return { results: [], success: true, meta: { duration: 0, changes: info.changes } };
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    this.db.record(this.sql, this.args);
    const stmt = this.db.sqlite.query(this.sql);
    const rows = options?.columnNames
      ? stmt.values(...asBindings(this.args))
      : stmt.values(...asBindings(this.args));
    return rows as T[];
  }
}

/** In-memory D1 fake backed by real SQLite, so the Worker's SQL is really executed. */
export class FakeD1 implements D1DatabaseLike {
  calls: Array<{ sql: string; args: unknown[] }> = [];
  batches = 0;
  rowsReturned = 0;

  constructor(readonly sqlite: Database) {}

  record(sql: string, args: unknown[]): void {
    // D1 caps bound parameters per query at 100; catch accidental N+1 IN lists in tests.
    if (args.length > 100) {
      throw new Error(`D1 query binds ${args.length} params (max 100): ${sql.slice(0, 80)}`);
    }
    this.calls.push({ sql, args });
  }

  prepare(query: string): D1PreparedStatement {
    return new FakeStatement(this, query);
  }

  async batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]> {
    this.batches += 1;
    const results: D1Result<T>[] = [];
    for (const statement of statements) {
      results.push(await statement.all<T>());
    }
    return results;
  }

  async exec(query: string): Promise<{ count: number; duration: number }> {
    this.sqlite.exec(query);
    return { count: 1, duration: 0 };
  }

  resetStats(): void {
    this.calls = [];
    this.batches = 0;
    this.rowsReturned = 0;
  }
}

type StoredObject = {
  bytes: Uint8Array;
  contentType: string | null;
  etag: string;
  customMetadata?: Record<string, string>;
};

function makeR2Object(key: string, stored: StoredObject, withBody: boolean): R2ObjectLike {
  const contentType = stored.contentType;
  return {
    key,
    size: stored.bytes.byteLength,
    etag: stored.etag,
    httpEtag: stored.etag,
    httpMetadata: contentType ? { contentType } : {},
    customMetadata: stored.customMetadata,
    body: withBody
      ? new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(stored.bytes.slice());
            controller.close();
          },
        })
      : null,
    writeHttpMetadata(headers: Headers): void {
      if (contentType) headers.set("Content-Type", contentType);
    },
    async arrayBuffer(): Promise<ArrayBuffer> {
      return stored.bytes.slice().buffer as ArrayBuffer;
    },
    async text(): Promise<string> {
      return new TextDecoder().decode(stored.bytes);
    },
  };
}

/** Minimal R2 bucket fake with the binding surface used by the Worker. */
export class FakeR2 implements R2BucketLike {
  objects = new Map<string, StoredObject>();
  gets = 0;
  heads = 0;
  puts = 0;

  async get(key: string): Promise<R2ObjectLike | null> {
    this.gets += 1;
    const stored = this.objects.get(key);
    return stored ? makeR2Object(key, stored, true) : null;
  }

  async head(key: string): Promise<R2ObjectLike | null> {
    this.heads += 1;
    const stored = this.objects.get(key);
    return stored ? makeR2Object(key, stored, false) : null;
  }

  async put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream | string | null,
    options?: { httpMetadata?: R2HttpMetadata; customMetadata?: Record<string, string> },
  ): Promise<R2ObjectLike> {
    this.puts += 1;
    const bytes = await bytesOf(value);
    const stored: StoredObject = {
      bytes,
      contentType: options?.httpMetadata?.contentType ?? null,
      etag: `"${fnvHex(Array.from(bytes).join(","))}"`,
      customMetadata: options?.customMetadata,
    };
    this.objects.set(key, stored);
    return makeR2Object(key, stored, false);
  }

  async delete(keys: string | string[]): Promise<void> {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }

  putRaw(key: string, bytes: Uint8Array, contentType: string | null): StoredObject {
    const stored: StoredObject = {
      bytes,
      contentType,
      etag: `"${fnvHex(Array.from(bytes).join(","))}"`,
    };
    this.objects.set(key, stored);
    return stored;
  }

  resetStats(): void {
    this.gets = 0;
    this.heads = 0;
    this.puts = 0;
  }
}

export type HarnessOptions = {
  vars?: Record<string, string>;
  cache?: CacheLike | null;
  fetchImpl?: typeof fetch;
  resolveHost?: HostResolver;
  seed?: boolean;
};

export type Harness = {
  sqlite: Database;
  db: FakeD1;
  r2: FakeR2;
  cache: CacheLike | null;
  env: Env;
  app: ReturnType<typeof createWebApp>;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  flush: () => Promise<void>;
  cleanup: () => void;
};

export const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8,
]);

export function createHarness(options: HarnessOptions = {}): Harness {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(SCHEMA);
  if (options.seed !== false) {
    sqlite.exec(SEED_TAGS);
    sqlite.exec(SEED_ITEMS);
  }
  const db = new FakeD1(sqlite);
  const r2 = new FakeR2();
  const cache = options.cache === undefined ? new MemoryCache() : options.cache;
  const env = {
    DB: db,
    IMAGES: r2,
    SITE_NAME: "pzz-link",
    VERSION: "1.0.0-test",
    INSTANT_UI: "off",
    INSTANT_UI_MAX_ITEMS: "300",
    IMAGE_FETCH: "off",
    IMAGE_MAX_BYTES: "2097152",
    IMAGE_TIMEOUT_MS: "2000",
    PAGE_CACHE_TTL: "300",
    SIDEBAR_CACHE_TTL: "300",
    IMAGE_CACHE_TTL: "86400",
    SEARCH_MAX_QUERY: "100",
    MAX_PAGE: "2000",
    ...(options.vars ?? {}),
  } as Env;
  const pending: Promise<unknown>[] = [];
  const ctx: ExecutionContextLike = {
    waitUntil(promise: Promise<unknown>): void {
      pending.push(Promise.resolve(promise).catch(() => undefined));
    },
    passThroughOnException(): void {
      // no-op
    },
  };
  const app = createWebApp({
    fetchImpl: options.fetchImpl,
    resolveHost: options.resolveHost,
    cache,
  });
  const flush = async (): Promise<void> => {
    while (pending.length > 0) {
      const batch = pending.splice(0, pending.length);
      await Promise.all(batch);
    }
  };
  return {
    sqlite,
    db,
    r2,
    cache,
    env,
    app,
    async request(path: string, init?: RequestInit): Promise<Response> {
      const response = await app.request(path, init, env, ctx as never);
      await flush();
      return response;
    },
    flush,
    cleanup(): void {
      try {
        sqlite.close();
      } catch {
        // already closed
      }
    },
  };
}

export function insertItem(
  sqlite: Database,
  values: {
    title: string;
    description?: string;
    url: string;
    comments?: string;
    image?: string;
    created_at?: string | null;
    updated_at?: string | null;
  },
  tagIds: number[] = [],
): number {
  const info = sqlite
    .query(
      "INSERT INTO items (title, description, url, comments, image, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      values.title,
      values.description ?? "",
      values.url,
      values.comments ?? "",
      values.image ?? "",
      values.created_at ?? "2026-02-01 10:00:00",
      values.updated_at ?? null,
    );
  const id = Number(info.lastInsertRowid);
  const link = sqlite.query("INSERT OR IGNORE INTO items_tags (item_id, tag_id) VALUES (?, ?)");
  for (const tagId of tagIds) link.run(id, tagId);
  return id;
}

export function countClass(html: string, className: string): number {
  return html.match(new RegExp(`class="${className}"`, "g"))?.length ?? 0;
}

export { NoopCache };
