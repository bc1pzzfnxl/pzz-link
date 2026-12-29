/** @jsxImportSource hono/jsx */
import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { Hono } from "hono";
import type { AppConfig } from "../config.ts";
import { compactItem, findItemById, fullItem, loadCollection } from "../domain/collection.ts";
import { contentTypeForExtension, getOrFetchImage } from "../domain/images.ts";
import { DEFAULT_USER_AGENT, filterItems, sortItems } from "../domain/items.ts";
import type { Collection } from "../domain/types.ts";
import {
  DEFAULT_OG_IMAGE_PATH,
  renderLlmsTxt,
  renderRobotsTxt,
  renderSitemapXml,
  SITE_DESCRIPTION,
} from "./seo.ts";
import { renderTagPaletteCss } from "./tag-palette.ts";
import {
  BookmarkList,
  buildSidebarModel,
  DetailView,
  imageSrc,
  Layout,
  ListHeader,
  type ListItem,
  LoadMore,
  NotFoundView,
  PAGE_SIZE,
  pageHref,
  tagHref,
} from "./views.tsx";

export type WebContext = { db: Database; config: AppConfig };

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

type StaticAsset = { file: string; contentType: string; cacheControl: string };

const STATIC_ASSETS: Record<string, StaticAsset> = {
  "/style.css": {
    file: "style.css",
    contentType: "text/css; charset=utf-8",
    cacheControl: "public, max-age=300",
  },
  "/app.js": {
    file: "app.js",
    contentType: "text/javascript; charset=utf-8",
    cacheControl: "public, max-age=300",
  },
  "/theme.js": {
    file: "theme.js",
    contentType: "text/javascript; charset=utf-8",
    cacheControl: "public, max-age=300",
  },
  "/favicon.svg": {
    file: "favicon.svg",
    contentType: "image/svg+xml",
    cacheControl: "public, max-age=86400",
  },
  "/og-default.png": {
    file: "og-default.png",
    contentType: "image/png",
    cacheControl: "public, max-age=86400",
  },
  "/fonts/Geist-Variable.woff2": {
    file: "fonts/Geist-Variable.woff2",
    contentType: "font/woff2",
    cacheControl: "public, max-age=31536000, immutable",
  },
  "/fonts/GeistMono-Variable.woff2": {
    file: "fonts/GeistMono-Variable.woff2",
    contentType: "font/woff2",
    cacheControl: "public, max-age=31536000, immutable",
  },
  "/fonts/GeistSerifVF.woff2": {
    file: "fonts/GeistSerifVF.woff2",
    contentType: "font/woff2",
    cacheControl: "public, max-age=31536000, immutable",
  },
  "/fonts/GeistPixelVF.woff2": {
    file: "fonts/GeistPixelVF.woff2",
    contentType: "font/woff2",
    cacheControl: "public, max-age=31536000, immutable",
  },
  "/fonts/Geist-LICENSE.txt": {
    file: "fonts/Geist-LICENSE.txt",
    contentType: "text/plain; charset=utf-8",
    cacheControl: "public, max-age=86400",
  },
};

function htmlDocument(node: unknown): string {
  return `<!DOCTYPE html>${String(node)}`;
}

function textDocumentResponse(body: string, contentType: string): Response {
  return new Response(body, {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=300",
      ...SECURITY_HEADERS,
    },
  });
}

function htmlResponse(node: unknown, status = 200): Response {
  return new Response(htmlDocument(node), {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS },
  });
}

function partialListResponse(
  items: ListItem[],
  collection: Collection,
  from: string,
  nextHref: string | null,
): Response {
  const html = String(<BookmarkList items={items} collection={collection} from={from} />);
  return new Response(JSON.stringify({ html, next: nextHref }), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
    },
  });
}

function requestedPage(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

function pageSlice<T>(
  items: T[],
  requested: number,
): { page: number; totalPages: number; pageItems: T[]; total: number } {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requested, totalPages);
  const pageItems = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  return { page, totalPages, pageItems, total };
}

/**
 * Public, strictly read-only viewer app. Only GET/HEAD routes exist: every
 * mutation method answers 405, and `/mcp` is never mounted here. The viewer
 * opens the database read-only and only writes to the image cache directory.
 */
// @lat: [[lat#Web viewer]]
export function createWebApp(ctx: WebContext): Hono {
  const { db, config } = ctx;
  const app = new Hono();

  // Compress text responses when the client accepts gzip. The page carries the
  // inert client bootstrap data, so compression keeps first load small.
  app.use("*", async (c, next) => {
    await next();
    const response = c.res;
    if (
      !response ||
      c.req.method === "HEAD" ||
      response.status === 204 ||
      response.status === 304
    ) {
      return;
    }
    const contentType = response.headers.get("content-type") ?? "";
    const compressible =
      contentType.startsWith("text/") || contentType.startsWith("application/json");
    if (!compressible || response.headers.has("content-encoding")) return;
    if (!(c.req.header("accept-encoding") ?? "").includes("gzip")) return;
    const body = await response.clone().arrayBuffer();
    if (body.byteLength < 1024) return;
    const headers = new Headers(response.headers);
    headers.set("Content-Encoding", "gzip");
    headers.set("Vary", "Accept-Encoding");
    headers.delete("Content-Length");
    c.res = new Response(Bun.gzipSync(new Uint8Array(body)), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  });

  for (const [route, asset] of Object.entries(STATIC_ASSETS)) {
    app.get(route, async () => {
      const file = Bun.file(join(config.publicDir, asset.file));
      if (!(await file.exists())) return new Response("not found", { status: 404 });
      return new Response(file, {
        headers: {
          "Content-Type": asset.contentType,
          "Cache-Control": asset.cacheControl,
          ...SECURITY_HEADERS,
        },
      });
    });
  }

  app.get("/tags.css", () => {
    const collection = loadCollection(db);
    return new Response(renderTagPaletteCss(collection), {
      headers: {
        "Content-Type": "text/css; charset=utf-8",
        "Cache-Control": "no-store",
        ...SECURITY_HEADERS,
      },
    });
  });

  app.get("/robots.txt", () =>
    textDocumentResponse(renderRobotsTxt(config.siteUrl), "text/plain; charset=utf-8"),
  );

  app.get("/sitemap.xml", () => {
    const collection = loadCollection(db);
    const tagEntries = [...new Set(collection.paths.values())]
      .sort((a, b) => a.localeCompare(b))
      .map((path) => ({ path: tagHref(path) }));
    const itemEntries = collection.items.map((item) => ({
      path: `/bookmark/${item.id}`,
      lastmod: item.updated_at || item.created_at,
    }));
    return textDocumentResponse(
      renderSitemapXml(config.siteUrl, [{ path: "/" }, ...tagEntries, ...itemEntries]),
      "application/xml; charset=utf-8",
    );
  });

  app.get("/llms.txt", () => {
    const collection = loadCollection(db);
    const model = buildSidebarModel(collection, null);
    const mainTags = [...model.pinnedRoots, ...model.otherRoots].map((tagId) => ({
      path: collection.paths.get(tagId) ?? "",
      description: collection.tags.get(tagId)?.description ?? "",
    }));
    return textDocumentResponse(
      renderLlmsTxt({
        siteName: config.siteName,
        baseUrl: config.siteUrl,
        mcpUrl: `${config.siteUrl.replace(/\/+$/, "")}/mcp`,
        mainTags,
      }),
      "text/plain; charset=utf-8",
    );
  });

  app.get("/healthz", (c) => c.json({ ok: true, service: "pzz-link" }));

  app.get("/", (c) => {
    const collection = loadCollection(db);
    const url = new URL(c.req.url);
    const untagged = url.searchParams.get("untagged") === "1";
    const requested = requestedPage(url.searchParams.get("page") ?? undefined);
    const filtered = sortItems(filterItems(collection, { untagged }), "created_desc");
    const { page, totalPages, pageItems, total } = pageSlice(
      filtered.map((item) => ({ ...compactItem(item, collection.paths), image: item.image })),
      requested,
    );
    const params = untagged ? { untagged: "1" } : {};
    const from = pageHref("/", params, 1);
    const nextHref = page < totalPages ? pageHref("/", params, page + 1) : null;
    if (url.searchParams.get("partial") === "1") {
      return partialListResponse(pageItems, collection, from, nextHref);
    }
    const model = buildSidebarModel(collection, null, untagged);
    const heading = untagged ? "Untagged" : "All bookmarks";
    const meta = `${total} bookmark${total === 1 ? "" : "s"}`;
    return htmlResponse(
      <Layout
        config={config}
        title={`${heading} · ${config.siteName}`}
        description={untagged ? "Untagged bookmarks" : SITE_DESCRIPTION}
        model={model}
        canonicalPath={untagged ? "/?untagged=1" : "/"}
        robots={untagged ? "noindex, follow" : "index, follow"}
      >
        <ListHeader heading={heading} meta={meta} />
        <BookmarkList items={pageItems} collection={collection} from={from} />
        <LoadMore nextHref={nextHref} remaining={Math.max(0, total - page * PAGE_SIZE)} />
      </Layout>,
    );
  });

  app.get("/tag/:path{.+}", (c) => {
    const collection = loadCollection(db);
    const rawPath = c.req.path.replace(/^\/tag\//, "");
    const segments = rawPath.split("/").map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
    const wanted = segments.join("/").toLowerCase();
    let activeTagId: number | null = null;
    for (const [tagId, path] of collection.paths) {
      if (path.toLowerCase() === wanted) {
        activeTagId = tagId;
        break;
      }
    }
    if (activeTagId === null) {
      const model = buildSidebarModel(collection, null);
      return htmlResponse(<NotFoundView config={config} model={model} />, 404);
    }

    const tag = collection.tags.get(activeTagId);
    const path = collection.paths.get(activeTagId) ?? segments.join("/");
    const requested = requestedPage(c.req.query("page"));
    const filtered = sortItems(filterItems(collection, { tag: activeTagId }), "created_desc");
    const { page, totalPages, pageItems, total } = pageSlice(
      filtered.map((item) => ({ ...compactItem(item, collection.paths), image: item.image })),
      requested,
    );
    const basePath = `/tag/${path.split("/").map(encodeURIComponent).join("/")}`;
    const from = basePath;
    const nextHref = page < totalPages ? pageHref(basePath, {}, page + 1) : null;
    if (c.req.query("partial") === "1") {
      return partialListResponse(pageItems, collection, from, nextHref);
    }
    const model = buildSidebarModel(collection, activeTagId);
    const heading = path.split("/").join(" / ");
    const meta = `${total} bookmark${total === 1 ? "" : "s"} in this folder`;
    return htmlResponse(
      <Layout
        config={config}
        title={`${heading} · ${config.siteName}`}
        description={tag?.description || `Bookmarks in ${heading}`}
        model={model}
        canonicalPath={basePath}
        ogImageAlt={`${heading} — ${config.siteName}`}
      >
        <ListHeader heading={heading} meta={meta} description={tag?.description || undefined} />
        <BookmarkList items={pageItems} collection={collection} from={from} />
        <LoadMore nextHref={nextHref} remaining={Math.max(0, total - page * PAGE_SIZE)} />
      </Layout>,
    );
  });

  app.get("/search", (c) => {
    const collection = loadCollection(db);
    const query = (c.req.query("q") ?? "").trim();
    const requested = requestedPage(c.req.query("page"));
    const model = buildSidebarModel(collection, null);
    const results = searchResults(collection, query);
    const { page, totalPages, pageItems, total } = pageSlice(results, requested);
    const from = pageHref("/search", { q: query }, 1);
    const nextHref =
      query && page < totalPages ? pageHref("/search", { q: query }, page + 1) : null;
    if (query && c.req.query("partial") === "1") {
      return partialListResponse(pageItems, collection, from, nextHref);
    }
    const meta = query
      ? `${total} result${total === 1 ? "" : "s"} for “${query}”`
      : "Type a keyword to search titles, descriptions, notes and URLs.";
    return htmlResponse(
      <Layout
        config={config}
        title={`Search · ${config.siteName}`}
        description="Search bookmarks"
        model={model}
        canonicalPath="/search"
        robots="noindex, follow"
      >
        <ListHeader heading="Search" meta={meta} query={query} />
        {query ? (
          <>
            <BookmarkList
              items={pageItems}
              collection={collection}
              from={from}
              emptyText="No results."
            />
            <LoadMore nextHref={nextHref} remaining={Math.max(0, total - page * PAGE_SIZE)} />
          </>
        ) : (
          <p class="empty">No search yet.</p>
        )}
      </Layout>,
    );
  });

  app.get("/bookmark/:id", (c) => {
    const collection = loadCollection(db);
    const id = Number(c.req.param("id"));
    const item = Number.isInteger(id) ? findItemById(collection.items, id) : undefined;
    if (!item) {
      const model = buildSidebarModel(collection, null);
      return htmlResponse(<NotFoundView config={config} model={model} />, 404);
    }
    // Only same-origin back links are allowed. Parsing with URL handles
    // backslash normalization (`/\evil.example` resolves to another origin),
    // scheme-relative URLs and non-http schemes.
    const fromParam = c.req.query("from");
    let from = "/";
    if (fromParam) {
      try {
        const requestOrigin = new URL(c.req.url).origin;
        const candidate = new URL(fromParam, requestOrigin);
        if (candidate.origin === requestOrigin) {
          from = `${candidate.pathname}${candidate.search}${candidate.hash}`;
        }
      } catch {
        from = "/";
      }
    }
    const activeTagId = item.tags[0] ?? null;
    const model = buildSidebarModel(collection, activeTagId);
    const full = fullItem(item, collection.paths);
    return htmlResponse(
      <Layout
        config={config}
        title={`${item.title || item.url} · ${config.siteName}`}
        description={item.description.slice(0, 160) || `Bookmark ${item.url}`}
        model={model}
        canonicalPath={`/bookmark/${item.id}`}
        ogType="article"
        ogImagePath={item.image ? imageSrc(item) : DEFAULT_OG_IMAGE_PATH}
        ogImageAlt={item.title || item.url || "Bookmark preview"}
        ogImageWidth={item.image ? null : undefined}
        ogImageHeight={item.image ? null : undefined}
      >
        <DetailView item={full} collection={collection} from={from} />
      </Layout>,
    );
  });

  app.get("/img/:id", async (c) => {
    try {
      const id = Number(c.req.param("id"));
      if (!Number.isInteger(id) || id <= 0) return new Response(null, { status: 404 });
      const collection = loadCollection(db);
      const item = findItemById(collection.items, id);
      if (!item?.image) return new Response(null, { status: 404 });
      const image = await getOrFetchImage(config.imageDir, id, item.image, {
        timeoutMs: config.timeoutMs,
        maxBytes: config.maxImageBytes,
        userAgent: `${DEFAULT_USER_AGENT} ${config.version}`,
      });
      return new Response(image.bytes as unknown as ArrayBuffer, {
        status: 200,
        headers: {
          "Content-Type": contentTypeForExtension(image.extension),
          "Cache-Control": "public, max-age=86400",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });

  app.all("*", (c) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") {
      const collection = loadCollection(db);
      return htmlResponse(
        <NotFoundView config={config} model={buildSidebarModel(collection, null)} />,
        404,
      );
    }
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" },
    });
  });

  return app;
}

function searchResults(collection: Collection, query: string): ListItem[] {
  const needle = query.toLocaleLowerCase();
  if (!needle) return [];
  const score = (item: Collection["items"][number]): number => {
    if (item.title.toLocaleLowerCase().includes(needle)) return 3;
    if (item.description.toLocaleLowerCase().includes(needle)) return 2;
    if (item.comments.toLocaleLowerCase().includes(needle)) return 2;
    if (item.url.toLocaleLowerCase().includes(needle)) return 1;
    return 0;
  };
  return collection.items
    .map((item) => ({ item, score: score(item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.item.id - a.item.id)
    .map((entry) => ({ ...compactItem(entry.item, collection.paths), image: entry.item.image }));
}
