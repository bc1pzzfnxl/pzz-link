/**
 * Display hostname; mirrors `displayHost` in src/domain/url.ts.
 * Kept local so the Worker bundle stays inside cloudflare/web.
 */
export function displayHost(url: string): string {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.replace(/^www\./, "");
  } catch {
    return url;
  }
}
