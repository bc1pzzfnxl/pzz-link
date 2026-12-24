import { PzzLinkError } from "./errors.ts";
import { fetchPublic, readLimitedBytes } from "./ssrf.ts";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, body: string) => {
    if (body.startsWith("#")) {
      const codePoint =
        body[1] === "x" || body[1] === "X"
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
        return String.fromCodePoint(codePoint);
      }
      return match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/** Strip tags, decode entities and collapse whitespace (titles, anchor text). */
export function stripHtmlText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function parseAttributes(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of raw.matchAll(pattern)) {
    const name = match[1]?.toLowerCase();
    if (!name || attrs.has(name)) continue;
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.set(name, decodeEntities(value));
  }
  return attrs;
}

export type ExtractedMetadata = {
  title: string | null;
  description: string | null;
  image: string | null;
};

/** Resolve a possibly relative URL against the page URL. */
export function resolveUrl(relative: string, baseUrl: string): string {
  try {
    return new URL(relative, baseUrl).toString();
  } catch {
    return relative;
  }
}

/**
 * Extract title, description and image the way Faved's DOMParser does:
 * og:title -> <title>; og:description -> meta description;
 * og:image -> twitter:image -> first <img src>. Returns null for fields that
 * are not present in the document.
 */
// @lat: [[lat#Security boundaries]]
export function extractMetadata(html: string, baseUrl: string): ExtractedMetadata {
  const metas: Map<string, string>[] = [];
  for (const match of html.matchAll(/<meta\b([^>]*)>/gi)) {
    if (match[1]) metas.push(parseAttributes(match[1]));
  }
  const metaContent = (attribute: "property" | "name", expected: string): string | null => {
    for (const attrs of metas) {
      if ((attrs.get(attribute) ?? "").toLowerCase() === expected && attrs.has("content")) {
        return (attrs.get("content") ?? "").trim();
      }
    }
    return null;
  };

  let title: string | null = metaContent("property", "og:title");
  if (title === null) {
    const titleTag = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
    if (titleTag?.[1] !== undefined) title = stripHtmlText(titleTag[1]);
  }

  const description =
    metaContent("property", "og:description") ?? metaContent("name", "description");

  let image: string | null =
    metaContent("property", "og:image") ?? metaContent("name", "twitter:image");
  if (image === null) {
    for (const match of html.matchAll(/<img\b([^>]*)>/gi)) {
      if (!match[1]) continue;
      const attrs = parseAttributes(match[1]);
      if (attrs.has("src")) {
        image = attrs.get("src") ?? "";
        break;
      }
    }
  }
  if (image) image = resolveUrl(image, baseUrl);

  return { title, description, image };
}

export type Metadata = { title: string; description: string; image: string; url: string };

export type FetchMetadataOptions = {
  timeoutMs: number;
  maxPageBytes: number;
  userAgent?: string;
};

/** Fetch a public page and extract bookmark metadata (SSRF-guarded, no persistence). */
export async function fetchMetadata(
  rawUrl: string,
  options: FetchMetadataOptions,
): Promise<Metadata> {
  if (!/^https?:\/\//i.test(rawUrl)) {
    throw new PzzLinkError("validation", "url must start with http:// or https://", undefined, 400);
  }
  const { response, finalUrl } = await fetchPublic(rawUrl, {
    timeoutMs: options.timeoutMs,
    headers: { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" },
    userAgent: options.userAgent,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new PzzLinkError(
      "upstream",
      `Page returned HTTP error: ${response.status}`,
      undefined,
      400,
    );
  }
  const bytes = await readLimitedBytes(response, options.maxPageBytes);
  const html = new TextDecoder("utf-8").decode(bytes);
  const extracted = extractMetadata(html, finalUrl);
  if (extracted.title === null && extracted.description === null && extracted.image === null) {
    throw new PzzLinkError("validation", "Failed to extract metadata", undefined, 400);
  }
  let host = rawUrl;
  try {
    host = new URL(rawUrl).hostname;
  } catch {
    // keep raw URL as fallback
  }
  return {
    title: extracted.title ?? host,
    description: extracted.description ?? "",
    image: extracted.image ?? "",
    url: rawUrl,
  };
}
