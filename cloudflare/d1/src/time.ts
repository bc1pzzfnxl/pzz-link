/**
 * Timestamp helpers for the D1 data layer.
 *
 * The Bun app stores Faved timestamps as local `YYYY-MM-DD HH:MM:SS` strings.
 * Workers run with UTC as their local timezone, so calling the original
 * `nowSql()` in a Worker would silently shift new timestamps by 1-2 hours.
 * `nowSqlParis` keeps the existing Europe/Paris wall-clock convention; callers
 * can inject another clock through the repository options.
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
export function nowSqlParis(date: Date = new Date()): string {
  return formatSqlInTimeZone(date, "Europe/Paris");
}
