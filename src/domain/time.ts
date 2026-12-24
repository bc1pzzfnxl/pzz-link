import type { Database } from "bun:sqlite";

/** Current local time in Faved's `YYYY-MM-DD HH:MM:SS` format. */
export function nowSql(date: Date = new Date()): string {
  return formatSql(date);
}

export function formatSql(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Run `fn` inside a transaction unless one is already active.
 * Write tools compose smaller write helpers, so nesting must be safe.
 */
export function withTransaction<T>(db: Database, fn: () => T): T {
  if (fn.constructor.name === "AsyncFunction") {
    throw new Error(
      "withTransaction callback must be synchronous; await before opening a transaction",
    );
  }
  const run = (): T => {
    const result = fn();
    if (
      result !== null &&
      (typeof result === "object" || typeof result === "function") &&
      typeof (result as { then?: unknown }).then === "function"
    ) {
      throw new Error(
        "withTransaction callback must be synchronous; await before opening a transaction",
      );
    }
    return result;
  };
  if (db.inTransaction) return run();
  return db.transaction(run)();
}

/** Faved roles accepted by the color picker. */
export const TAG_COLORS = ["gray", "green", "red", "yellow", "aqua", "white", "black"] as const;

export function assertTagColor(color: string): void {
  if (!(TAG_COLORS as readonly string[]).includes(color)) {
    throw new Error(`color must be one of ${TAG_COLORS.join(", ")}`);
  }
}
