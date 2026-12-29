export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

export const IMAGE_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
};

export function baseHeaders(extra: Record<string, string> = {}): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return headers;
}

export function htmlResponse(
  html: string,
  options: { status?: number; cacheControl?: string } = {},
): Response {
  const extra: Record<string, string> = { "Content-Type": "text/html; charset=utf-8" };
  if (options.cacheControl) extra["Cache-Control"] = options.cacheControl;
  const body = html.startsWith("<!DOCTYPE html>") ? html : `<!DOCTYPE html>${html}`;
  return new Response(body, { status: options.status ?? 200, headers: baseHeaders(extra) });
}

export function textResponse(
  text: string,
  options: { status?: number; extra?: Record<string, string> } = {},
): Response {
  return new Response(text, {
    status: options.status ?? 200,
    headers: baseHeaders({
      "Content-Type": "text/plain; charset=utf-8",
      ...(options.extra ?? {}),
    }),
  });
}

export function jsonResponse(
  value: unknown,
  options: { status?: number; cacheControl?: string } = {},
): Response {
  const extra: Record<string, string> = { "Content-Type": "application/json; charset=utf-8" };
  if (options.cacheControl) extra["Cache-Control"] = options.cacheControl;
  return new Response(JSON.stringify(value), {
    status: options.status ?? 200,
    headers: baseHeaders(extra),
  });
}
