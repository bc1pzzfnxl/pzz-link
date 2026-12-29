/** URL helpers kept in parity with `src/domain/url.ts` (no runtime-specific imports). */

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
]);

/**
 * Stable comparison key for URLs: lowercase scheme/host, no credentials,
 * no default port, no fragment, no tracking params, no trailing slash,
 * sorted query parameters.
 */
export function normalizeUrl(url: string): string {
  const raw = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return raw;
  }
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port;
  const isDefaultPort =
    (scheme === "http" && port === "80") || (scheme === "https" && port === "443");
  const authority = port && !isDefaultPort ? `${host}:${port}` : host;
  const path = parsed.pathname.replace(/\/+$/, "");
  const params = [...parsed.searchParams.entries()]
    .filter(([key]) => {
      const lower = key.toLowerCase();
      return !lower.startsWith("utm_") && !TRACKING_PARAMS.has(lower);
    })
    .sort(([keyA, valueA], [keyB, valueB]) => {
      if (keyA !== keyB) return keyA < keyB ? -1 : 1;
      if (valueA !== valueB) return valueA < valueB ? -1 : 1;
      return 0;
    });
  const query = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : "";
  return `${scheme}://${authority}${path}${query}`;
}

/** Hostname used by domain filters; empty when the URL cannot be parsed. */
export function urlHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function isValidHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
