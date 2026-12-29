/**
 * Minimal structural types for the D1 Workers Binding API.
 *
 * They intentionally mirror the subset used by the pzz-link data layer so the
 * code can be type-checked and tested with a local bun:sqlite adapter without
 * pulling @cloudflare/workers-types into the Bun app.
 */

export type D1Meta = {
  duration?: number;
  changes?: number;
  last_row_id?: number;
  rows_read?: number;
  rows_written?: number;
  [key: string]: unknown;
};

export type D1Result<T = Record<string, unknown>> = {
  success: boolean;
  results: T[];
  meta: D1Meta;
};

export type D1PreparedStatement = {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
};

export type D1Database = {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec?(query: string): Promise<unknown>;
};
