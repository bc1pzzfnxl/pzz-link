import { PzzLinkError } from "./errors.ts";

/**
 * Workers metadata fetch.
 *
 * Difference from the Bun server (`src/domain/ssrf.ts`): Workers cannot resolve
 * DNS before fetching, so this skeleton only rejects obvious non-public targets
 * (localhost, private IP literals, `.local`/`.internal` names), refuses
 * credentials in URLs and does not follow redirects. The Bun server's DNS
 * pinning is stronger; see `cloudflare/docs/mcp.md` (open risks).
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

function decodeEntities(input: string): string {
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

function stripHtmlText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function parseAttributes(raw: string): Map<string, string> {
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

function resolveUrl(relative: string, baseUrl: string): string {
  try {
    return new URL(relative, baseUrl).toString();
  } catch {
    return relative;
  }
}

export type ExtractedMetadata = {
  title: string | null;
  description: string | null;
  image: string | null;
};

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

function isPublicIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a >= 224) return false;
  return true;
}

function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (host.startsWith("[") || host.includes(":")) return true; // IPv6 literals: unsupported in the Workers skeleton
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return !isPublicIpv4(host);
  return false;
}

function assertFetchableUrl(rawUrl: string): URL {
  if (!/^https?:\/\//i.test(rawUrl)) {
    throw new PzzLinkError("validation", "url must start with http:// or https://");
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new PzzLinkError("validation", "url must be a valid http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PzzLinkError("validation", "url must be a valid http(s) URL");
  }
  if (parsed.username || parsed.password) {
    throw new PzzLinkError("validation", "url must not contain credentials");
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new PzzLinkError("validation", "url targets a private or local address");
  }
  return parsed;
}

async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let received = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        throw new PzzLinkError("validation", `Page is larger than ${maxBytes} bytes`);
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  return text + decoder.decode();
}

export type Metadata = { title: string; description: string; image: string; url: string };

export type MetadataOptions = {
  timeoutMs?: number;
  maxPageBytes?: number;
  userAgent?: string;
};

export async function fetchUrlMetadata(
  rawUrl: string,
  options: MetadataOptions = {},
): Promise<Metadata> {
  assertFetchableUrl(rawUrl);
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxPageBytes = options.maxPageBytes ?? 2 * 1024 * 1024;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(rawUrl, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        "user-agent": options.userAgent ?? "pzz-link",
      },
    });
    if (response.status >= 300 && response.status < 400) {
      throw new PzzLinkError("validation", "Redirects are not followed for metadata fetches");
    }
    if (response.status < 200 || response.status >= 300) {
      throw new PzzLinkError("upstream", `Page returned HTTP error: ${response.status}`);
    }
    const html = await readLimitedText(response, maxPageBytes);
    const extracted = extractMetadata(html, rawUrl);
    if (extracted.title === null && extracted.description === null && extracted.image === null) {
      throw new PzzLinkError("validation", "Failed to extract metadata");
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
  } catch (error) {
    if (error instanceof PzzLinkError) throw error;
    throw new PzzLinkError("upstream", "Failed to fetch URL");
  } finally {
    clearTimeout(timer);
  }
}
