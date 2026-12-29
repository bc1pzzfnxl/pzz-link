/**
 * Timestamp and tag-color helpers.
 *
 * The Bun app stores Faved timestamps as local `YYYY-MM-DD HH:MM:SS` strings
 * (Europe/Paris on the reference deployment). Workers run with UTC as their
 * local timezone, so `nowSql` formats in Europe/Paris explicitly to avoid
 * shifting new timestamps by 1-2 hours. Matches `cloudflare/d1/src/time.ts`.
 */

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

/** Format `date` as `YYYY-MM-DD HH:MM:SS` in the given IANA timezone. */
export function formatSqlInTimeZone(date: Date, timeZone = "Europe/Paris"): string {
  const parts = formatterFor(timeZone).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")} ${value("hour")}:${value("minute")}:${value("second")}`;
}

/** Current Europe/Paris wall-clock time in Faved's SQL timestamp format. */
export function nowSql(date: Date = new Date()): string {
  return formatSqlInTimeZone(date, "Europe/Paris");
}

/** ISO UTC timestamp without milliseconds, used by JSON exports. */
export function isoUtcNow(date: Date = new Date()): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

/** Faved roles accepted by the color picker. */
export const TAG_COLORS = ["gray", "green", "red", "yellow", "aqua", "white", "black"] as const;
