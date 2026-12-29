export const SITE_DESCRIPTION =
  "A public, read-only IT watch of apps, tools and resources, sorted and chosen by hand.";
export const DEFAULT_OG_IMAGE_PATH = "/og-default.png";
export const DEFAULT_OG_IMAGE_WIDTH = 1200;
export const DEFAULT_OG_IMAGE_HEIGHT = 630;

export type SitemapEntry = {
  path: string;
  lastmod?: string | null;
};

export function trimBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

export function absoluteUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = trimBaseUrl(baseUrl);
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function renderSitemapXml(baseUrl: string, entries: SitemapEntry[]): string {
  const urls = entries.map((entry) => {
    const lastmod = entry.lastmod?.trim().slice(0, 10);
    return `  <url><loc>${escapeXml(absoluteUrl(baseUrl, entry.path))}</loc>${
      lastmod ? `<lastmod>${escapeXml(lastmod)}</lastmod>` : ""
    }</url>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

export function renderRobotsTxt(baseUrl: string): string {
  return [
    "User-agent: *",
    "Allow: /",
    "",
    `Sitemap: ${absoluteUrl(baseUrl, "/sitemap.xml")}`,
    "",
  ].join("\n");
}

export type LlmsTag = {
  path: string;
  description: string;
};

export function renderLlmsTxt({
  siteName,
  baseUrl,
  mcpUrl,
  mainTags,
}: {
  siteName: string;
  baseUrl: string;
  mcpUrl: string;
  mainTags: LlmsTag[];
}): string {
  const lines = [
    `# ${siteName}`,
    "",
    `> ${SITE_DESCRIPTION}`,
    "",
    "## MCP",
    "",
    "Public read-only MCP endpoint (Streamable HTTP, no authentication):",
    "",
    absoluteUrl(baseUrl, mcpUrl),
    "",
    "Read-only tools: pzz_link_status, list_bookmarks, get_bookmark, search_bookmarks, list_tags, get_tag, collection_stats, find_duplicates, export_bookmarks.",
    "",
    "## Site",
    "",
    `- [All bookmarks](${absoluteUrl(baseUrl, "/")})`,
    `- [Sitemap](${absoluteUrl(baseUrl, "/sitemap.xml")})`,
    "",
  ];
  if (mainTags.length > 0) {
    lines.push("## Categories", "");
    for (const tag of mainTags) {
      const path = `/tag/${tag.path
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/")}`;
      const description = tag.description.trim();
      lines.push(
        `- [${tag.path}](${absoluteUrl(baseUrl, path)})${description ? `: ${description}` : ""}`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}
