import type { D1PreparedStatement } from "./types.ts";

/** Small helpers around the D1 prepared-statement API. */

export async function allRows<T>(statement: D1PreparedStatement): Promise<T[]> {
  const result = await statement.all<T>();
  return result.results ?? [];
}

export async function firstRow<T>(statement: D1PreparedStatement): Promise<T | null> {
  return (await statement.first<T>()) ?? null;
}

export async function runStatement(
  statement: D1PreparedStatement,
): Promise<{ changes: number; lastRowId: number }> {
  const result = await statement.run();
  return {
    changes: Number(result.meta?.changes ?? 0),
    lastRowId: Number(result.meta?.last_row_id ?? 0),
  };
}
