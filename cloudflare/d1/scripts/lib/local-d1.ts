/**
 * Local D1-compatible adapter backed by bun:sqlite, for unit tests and the
 * offline parity CLI. It mirrors the D1 Workers Binding API subset used by
 * cloudflare/d1/src/repository.ts and enforces the D1 limits that matter for
 * generated SQL (100 bound parameters, 100 KB statement length, no undefined).
 *
 * This is NOT production code: production uses the real env.DB binding.
 */
import { Database } from "bun:sqlite";
import type {
  D1Database,
  D1Meta,
  D1PreparedStatement,
  D1Result,
} from "../../src/d1-types.ts";
import { D1_LIMITS } from "../../src/sql-export.ts";

function normalizeParam(value: unknown): unknown {
  if (value === undefined) {
    throw new Error("D1_TYPE_ERROR: undefined is not a supported bind value");
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

function returnsRows(sql: string): boolean {
  const withoutComments = sql.replace(/^\s*--.*$/gm, "").trim();
  const keyword = withoutComments.split(/\s+/)[0]?.toUpperCase() ?? "";
  if (keyword === "SELECT" || keyword === "PRAGMA" || keyword === "WITH") return true;
  return /\bRETURNING\b/i.test(withoutComments);
}

class LocalD1Statement implements D1PreparedStatement {
  constructor(
    private readonly owner: LocalD1Database,
    readonly sql: string,
    readonly params: unknown[] = [],
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new LocalD1Statement(this.owner, this.sql, values.map(normalizeParam));
  }

  private checkLimits(): void {
    if (this.params.length > D1_LIMITS.maxBoundParameters) {
      throw new Error(
        `too many SQL variables: ${this.params.length} > ${D1_LIMITS.maxBoundParameters}`,
      );
    }
    const bytes = new TextEncoder().encode(this.sql).length;
    if (bytes > D1_LIMITS.maxSqlStatementBytes) {
      throw new Error(`Statement too long: ${bytes} > ${D1_LIMITS.maxSqlStatementBytes}`);
    }
  }

  execute(): D1Result {
    this.checkLimits();
    const db = this.owner.raw;
    if (returnsRows(this.sql)) {
      const rows = db.query(this.sql).all(...(this.params as never[])) as Record<string, unknown>[];
      const lastRowId = Number(
        (db.query("SELECT last_insert_rowid() AS id").get() as { id?: number } | null)?.id ?? 0,
      );
      const meta: D1Meta = {
        changes: 0,
        last_row_id: lastRowId,
        rows_read: rows.length,
        rows_written: 0,
      };
      return { success: true, results: rows, meta };
    }
    const result = db.query(this.sql).run(...(this.params as never[]));
    const meta: D1Meta = {
      changes: Number(result.changes ?? 0),
      last_row_id: Number(result.lastInsertRowid ?? 0),
      rows_read: 0,
      rows_written: Number(result.changes ?? 0),
    };
    return { success: true, results: [], meta };
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    this.checkLimits();
    const row = this.owner.raw.query(this.sql).get(...(this.params as never[])) as
      | Record<string, unknown>
      | null;
    if (!row) return null;
    if (column !== undefined) return (row[column] ?? null) as T | null;
    return row as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.execute() as D1Result<T>;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.execute() as D1Result<T>;
  }
}

export class LocalD1Database implements D1Database {
  readonly raw: Database;
  batchCalls = 0;
  statementCount = 0;

  constructor(path = ":memory:") {
    this.raw = new Database(path);
    this.raw.exec("PRAGMA foreign_keys = ON;");
    this.raw.exec("PRAGMA busy_timeout = 5000;");
  }

  prepare(query: string): D1PreparedStatement {
    return new LocalD1Statement(this, query);
  }

  async batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]> {
    this.batchCalls += 1;
    this.statementCount += statements.length;
    const local = statements.map((statement) => {
      if (!(statement instanceof LocalD1Statement)) {
        throw new Error("LocalD1Database.batch only accepts statements from the same adapter");
      }
      return statement;
    });
    const run = this.raw.transaction(() => local.map((statement) => statement.execute()));
    return run() as D1Result<T>[];
  }

  async exec(query: string): Promise<unknown> {
    this.raw.exec(query);
    return { count: 1 };
  }

  /** Apply a migration file (multiple statements, comments allowed). */
  applySql(sql: string): void {
    this.raw.exec(sql);
  }

  close(): void {
    this.raw.close();
  }
}
