/** @jsxImportSource hono/jsx */
import { type Context, Hono } from "hono";
import {
  type CacheLike,
  cacheGet,
  cacheRequest,
  cacheSet,
  cacheStatus,
  runtimeCache,
} from "./cache.ts";
import { loadWebConfig, type WebConfig } from "./config.ts";
import {
  type FullItemRow,
  loadAllItems,
  loadAllLinks,
  loadItem,
  loadItemImage,
  loadPage,
  loadSitemapRows,
  loadSidebarSnapshot,
  type PageQuery,
  type PageResult,
} from "./db.ts";
import type { Env } from "./env.ts";
import {
  fetchAndStoreImage,
  getStoredImage,
  ifNoneMatchMatches,
  imageNotFoundResponse,
  imageObjectKey,
  imageResponseFromBytes,
  imageResponseFromObject,
} from "./images.ts";
import { baseHeaders, htmlResponse, jsonResponse, textResponse } from "./security.ts";
import {
  buildSidebarModel,
  buildTagTree,
  type SidebarModel,
  type SidebarSnapshot,
  type TagTree,
} from "./sidebar.ts";
import { createDohResolver, type HostResolver } from "./ssrf.ts";
import {
  DEFAULT_OG_IMAGE_PATH,
  renderLlmsTxt,
  renderRobotsTxt,
  renderSitemapXml,
  SITE_DESCRIPTION,
  trimBaseUrl,
} from "./seo.ts";
import { renderTagPaletteCss } from "./tag-palette.ts";
import type { ExecutionContextLike } from "./types.ts";
import {
  BookmarkList,
  clientBootstrap,
  DetailView,
  imageSrc,
  Layout,
  ListHeader,
  LoadMore,
  NotFoundView,
  PAGE_SIZE,
  pageHref,
  renderSidebarHtml,
  type SnapshotItem,
} from "./views.tsx";

type AppEnv = { Bindings: Env };

export type WebAppOverrides = {
  fetchImpl?: typeof fetch;
  resolveHost?: HostResolver;
  /** Use MemoryCache/NoopCache in tests; `undefined` means runtime `caches.default`. */
  cache?: CacheLike | null;
};

/** Cache only the first N list pages to bound cache cardinality from scanners. */
const CACHEABLE_PAGE_LIMIT = 100;
const CACHEABLE_SEARCH_QUERY_LENGTH = 64;
const CACHEABLE_TAG_PATH_LENGTH = 160;

type Resolved = {
  config: WebConfig;
  cache: CacheLike | null;
  ctx: ExecutionContextLike | undefined;
};

type ListKind = "all" | "untagged" | "tag" | "search";

type ListSpec = {
  kind: ListKind;
  tagId?: number;
  tagDescription?: string;
  q?: string;
};

function resolveDeps(c: Context<AppEnv>, overrides: WebAppOverrides): Resolved {
  const config = loadWebConfig(c.env);
  const cache = overrides.cache !== undefined ? overrides.cache : runtimeCache();
  let ctx: ExecutionContextLike | undefined;
  try {
    ctx = c.executionCtx as unknown as ExecutionContextLike;
  } catch {
    ctx = undefined;
  }
  return { config, cache, ctx };
}

function requestedPage(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
}

function isSnapshot(value: unknown): value is SidebarSnapshot {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<SidebarSnapshot>;
  return (
    candidate.v === 1 &&
    Array.isArray(candidate.tags) &&
    Array.isArray(candidate.counts) &&
    typeof candidate.totalItems === "number" &&
    typeof candidate.untaggedCount === "number"
  );
}

/**
 * Sidebar snapshot cache (TTL 300 s by default): a single D1 batch (tags,
 * links, total) is shared by every page and every request served from cache.
 */
async function sidebarSnapshotFor(
  c: Context<AppEnv>,
  config: WebConfig,
  cache: CacheLike | null,
  ctx: ExecutionContextLike | undefined,
): Promise<SidebarSnapshot> {
  const origin = new URL(c.req.url).origin;
  const cacheable = config.sidebarCacheTtlSeconds > 0 && c.req.method === "GET";
  const key = cacheable && cache ? cacheRequest(origin, `/_pzz/cache/sidebar?v=1&app=${encodeURIComponent(config.version)}`) : null;
  if (key && cache) {
    const hit = await cacheGet(cache, key);
    if (hit) {
      try {
        const parsed: unknown = JSON.parse(await hit.text());
        if (isSnapshot(parsed)) return parsed;
      } catch {
        // corrupt cache entry: fall through to D1
      }
    }
  }
  const snapshot = await loadSidebarSnapshot(c.env.DB);
  if (key && cache) {
    const response = new Response(JSON.stringify(snapshot), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": `public, max-age=${config.sidebarCacheTtlSeconds}, s-maxage=${config.sidebarCacheTtlSeconds}`,
      },
    });
    cacheSet(cache, key, response, ctx);
  }
  return snapshot;
}

/**
 * Cache the pre-rendered inner HTML of the default sidebar (no active tag).
 * Used by `/` and `/search` so a page miss does not re-render 100+ tag rows.
 */
async function sidebarHtmlFor(
  c: Context<AppEnv>,
  config: WebConfig,
  cache: CacheLike | null,
  ctx: ExecutionContextLike | undefined,
  snapshot: SidebarSnapshot,
): Promise<string | null> {
  if (!cache || config.sidebarCacheTtlSeconds <= 0 || c.req.method !== "GET") return null;
  const origin = new URL(c.req.url).origin;
  const key = cacheRequest(
    origin,
    `/_pzz/cache/sidebar-html?v=3&site=${encodeURIComponent(config.siteName)}&app=${encodeURIComponent(config.version)}`,
  );
  const hit = await cacheGet(cache, key);
  if (hit) return await hit.text();
  const model = buildSidebarModel(snapshot, null, false);
  const html = renderSidebarHtml(model, config.siteName);
  const response = new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": `public, max-age=${config.sidebarCacheTtlSeconds}, s-maxage=${config.sidebarCacheTtlSeconds}`,
    },
  });
  cacheSet(cache, key, response, ctx);
  return html;
}

function canonicalKey(
  origin: string,
  pathname: string,
  params: Record<string, string | undefined>,
): Request {
  const url = new URL(pathname, origin);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") url.searchParams.set(key, value);
  }
  return new Request(url.toString(), { method: "GET" });
}

function pageCacheControl(config: WebConfig): string {
  if (config.pageCacheTtlSeconds <= 0) return "no-store";
  return `public, max-age=0, s-maxage=${config.pageCacheTtlSeconds}, stale-while-revalidate=${config.pageCacheTtlSeconds * 2}`;
}

function imageCacheControl(config: WebConfig): string {
  if (config.imageCacheTtlSeconds <= 0) return "no-store";
  return `public, max-age=${config.imageCacheTtlSeconds}, s-maxage=${config.imageCacheTtlSeconds}`;
}

/** Revalidate a cached response against If-None-Match before serving it as a hit. */
function cachedHit(hit: Response, request: Request): Response {
  const etag = hit.headers.get("etag");
  if (etag && ifNoneMatchMatches(request.headers.get("if-none-match"), etag)) {
    const headers = new Headers(hit.headers);
    headers.delete("content-length");
    headers.delete("content-type");
    headers.set("X-Pzz-Cache", "HIT");
    return new Response(null, { status: 304, headers });
  }
  return cacheStatus(hit, "HIT");
}

function sanitizeFrom(
  value: string | null,
  requestUrl: string,
): { from: string; isDefault: boolean } {
  if (!value) return { from: "/", isDefault: true };
  try {
    const origin = new URL(requestUrl).origin;
    const candidate = new URL(value, origin);
    if (candidate.origin === origin) {
      const from = `${candidate.pathname}${candidate.search}${candidate.hash}`;
      return { from, isDefault: from === "/" };
    }
  } catch {
    // fall through
  }
  return { from: "/", isDefault: true };
}

function fnv1a(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

async function inlineSnapshotFor(
  c: Context<AppEnv>,
  config: WebConfig,
  model: SidebarModel,
  snapshot: SidebarSnapshot,
): Promise<string | null> {
  if (config.instantUi !== "inline") return null;
  if (snapshot.totalItems > config.instantUiMaxItems) return null;
  const [items, links] = await Promise.all([
    loadAllItems(c.env.DB, config.instantUiMaxItems),
    loadAllLinks(c.env.DB),
  ]);
  if (items.length > config.instantUiMaxItems) return null;
  const tagsByItem = new Map<number, number[]>();
  for (const [itemId, tagId] of links) {
    const existing = tagsByItem.get(itemId);
    if (existing) existing.push(tagId);
    else tagsByItem.set(itemId, [tagId]);
  }
  const rows: SnapshotItem[] = items.map((item) => ({
    ...item,
    tags: tagsByItem.get(item.id) ?? [],
  }));
  return clientBootstrap(model, rows, config.siteName);
}

function bookmarksLabel(total: number): string {
  return `${total} bookmark${total === 1 ? "" : "s"}`;
}

type ListRenderInput = {
  spec: ListSpec;
  snapshot: SidebarSnapshot;
  model: SidebarModel;
  q: string;
  partial: boolean;
  cacheable: boolean;
  config: WebConfig;
  mcpUrl: string | null;
  siteUrl: string;
  sidebarHtml?: string | null;
};

function publicSiteUrl(c: Context<AppEnv>, config: WebConfig): string {
  return config.siteUrl ? trimBaseUrl(config.siteUrl) : new URL(c.req.url).origin;
}

function publicMcpUrl(c: Context<AppEnv>, config: WebConfig): string | null {
  if (!config.publicMcpEnabled) return null;
  return `${publicSiteUrl(c, config)}/mcp`;
}

async function buildListResponse(c: Context<AppEnv>, input: ListRenderInput): Promise<Response> {
  const { spec, snapshot, model, q, partial, cacheable, config } = input;
  const isSearch = spec.kind === "search";
  const tagId = spec.tagId ?? null;
  const searchEmpty = isSearch && q === "";

  let result: PageResult = { items: [], total: 0, page: 1, totalPages: 1 };
  if (!searchEmpty) {
    const page = requestedPage(new URL(c.req.url).searchParams.get("page") ?? undefined);
    const query: PageQuery =
      spec.kind === "search"
        ? { kind: "search", q, page }
        : spec.kind === "tag"
          ? { kind: "tag", tagId: tagId as number, page }
          : { kind: spec.kind, page };
    result = await loadPage(c.env.DB, model, query, PAGE_SIZE, config.maxPage);
  }

  let basePath = "/";
  let params: Record<string, string | undefined> = {};
  if (spec.kind === "untagged") {
    params = { untagged: "1" };
  } else if (spec.kind === "tag") {
    const tagPath = model.paths.get(tagId as number) ?? "";
    basePath = `/tag/${tagPath
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/")}`;
  } else if (isSearch) {
    basePath = "/search";
    params = { q };
  }

  const from = pageHref(basePath, params, 1);
  const nextHref =
    !searchEmpty && result.page < result.totalPages
      ? pageHref(basePath, params, result.page + 1)
      : null;
  const remaining = Math.max(0, result.total - result.page * PAGE_SIZE);

  const heading =
    spec.kind === "all"
      ? "All bookmarks"
      : spec.kind === "untagged"
        ? "Untagged"
        : spec.kind === "tag"
          ? (model.paths.get(tagId as number) ?? "").split("/").join(" / ")
          : "Search";
  const meta = isSearch
    ? q
      ? `${result.total} result${result.total === 1 ? "" : "s"} for “${q}”`
      : "Type a keyword to search titles, descriptions, notes and URLs."
    : spec.kind === "tag"
      ? `${bookmarksLabel(result.total)} in this folder`
      : bookmarksLabel(result.total);
  const title = isSearch ? `Search · ${config.siteName}` : `${heading} · ${config.siteName}`;
  const description = isSearch
    ? "Search bookmarks"
    : spec.kind === "untagged"
      ? "Untagged bookmarks"
      : spec.kind === "tag"
        ? spec.tagDescription || `Bookmarks in ${heading}`
        : SITE_DESCRIPTION;
  const canonicalPath = isSearch
    ? "/search"
    : spec.kind === "untagged"
      ? "/?untagged=1"
      : spec.kind === "tag"
        ? basePath
        : "/";
  const robots = isSearch || spec.kind === "untagged" ? "noindex, follow" : "index, follow";

  if (partial && (spec.kind !== "search" || q !== "")) {
    const html = String(
      <BookmarkList
        items={result.items}
        model={model}
        from={from}
        emptyText={isSearch ? "No results." : "No bookmarks here."}
      />,
    );
    return jsonResponse(
      { html, next: nextHref, meta, remaining },
      { cacheControl: "no-store" },
    );
  }

  const snapshotJson = partial ? null : await inlineSnapshotFor(c, config, model, snapshot);

  const page = (
    <Layout
      config={config}
      title={title}
      description={description}
      model={model}
      snapshot={snapshotJson}
      sidebarHtml={input.sidebarHtml ?? null}
      mcpUrl={input.mcpUrl}
      siteUrl={input.siteUrl}
      canonicalPath={canonicalPath}
      robots={robots}
      ogImageAlt={spec.kind === "tag" ? `${heading} — ${config.siteName}` : undefined}
    >
      <ListHeader
        heading={heading}
        meta={meta}
        description={spec.kind === "tag" ? spec.tagDescription || undefined : undefined}
        query={isSearch ? q : undefined}
      />
      {isSearch && q === "" ? (
        <p class="empty">No search yet.</p>
      ) : (
        <>
          <BookmarkList
            items={result.items}
            model={model}
            from={from}
            emptyText={isSearch ? "No results." : "No bookmarks here."}
          />
          <LoadMore nextHref={nextHref} remaining={remaining} />
        </>
      )}
    </Layout>
  );
  return htmlResponse(String(page), {
    cacheControl: cacheable ? pageCacheControl(config) : "no-store",
  });
}

function resolveTag(tree: TagTree, rawPath: string): number | null {
  const segments = rawPath.split("/").map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  });
  const wanted = segments.join("/").toLowerCase();
  for (const [tagId, path] of tree.paths) {
    if (path.toLowerCase() === wanted) return tagId;
  }
  return null;
}

export function createWebApp(overrides: WebAppOverrides = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const fetchImpl = overrides.fetchImpl ?? fetch;
  const resolveHost = overrides.resolveHost ?? createDohResolver(fetchImpl);

  const get = (
    path: string,
    handler: (c: Context<AppEnv>) => Promise<Response> | Response,
  ): void => {
    app.on(["GET", "HEAD"], path, handler);
  };

  // HEAD returns the GET headers with an empty body. Do this after handlers so
  // the full response can still be written to the cache on a GET miss.
  app.use("*", async (c, next) => {
    await next();
    if (c.req.method === "HEAD" && c.res && c.res.body !== null) {
      c.res = new Response(null, {
        status: c.res.status,
        statusText: c.res.statusText,
        headers: c.res.headers,
      });
    }
  });

  async function handleList(c: Context<AppEnv>, spec: ListSpec): Promise<Response> {
    const url = new URL(c.req.url);
    const { config, cache, ctx } = resolveDeps(c, overrides);
    const q =
      spec.kind === "search"
        ? (spec.q ?? url.searchParams.get("q") ?? "").trim().slice(0, config.searchMaxQuery)
        : "";
    const partialRequested = url.searchParams.get("partial") === "1";
    const partial = partialRequested && (spec.kind !== "search" || q.length > 0);
    const page = Math.min(requestedPage(url.searchParams.get("page") ?? undefined), config.maxPage);

    const canCache =
      c.req.method === "GET" &&
      !partialRequested &&
      config.pageCacheTtlSeconds > 0 &&
      page <= CACHEABLE_PAGE_LIMIT &&
      (spec.kind !== "search" || q.length <= CACHEABLE_SEARCH_QUERY_LENGTH) &&
      url.pathname.length <= CACHEABLE_TAG_PATH_LENGTH;

    let cacheKey: Request | null = null;
    if (canCache) {
      const pageParam = page > 1 ? String(page) : undefined;
      if (spec.kind === "untagged") {
        cacheKey = canonicalKey(url.origin, "/", {
          untagged: "1",
          page: pageParam,
          pzz_v: config.version,
        });
      } else if (spec.kind === "tag") {
        cacheKey = canonicalKey(url.origin, url.pathname, { page: pageParam, pzz_v: config.version });
      } else if (spec.kind === "search") {
        cacheKey = canonicalKey(url.origin, "/search", {
          q: q || undefined,
          page: pageParam,
          pzz_v: config.version,
        });
      } else {
        cacheKey = canonicalKey(url.origin, "/", { page: pageParam, pzz_v: config.version });
      }
      if (cacheKey) {
        const hit = await cacheGet(cache, cacheKey);
        if (hit) return cachedHit(hit, c.req.raw);
      }
    }

    const snapshot = await sidebarSnapshotFor(c, config, cache, ctx);
    const siteUrl = publicSiteUrl(c, config);
    const mcpUrl = publicMcpUrl(c, config);
    const defaultSidebarHtml =
      spec.kind === "all" || spec.kind === "search"
        ? await sidebarHtmlFor(c, config, cache, ctx, snapshot)
        : null;

    if (spec.kind === "tag") {
      const rawPath = url.pathname.replace(/^\/tag\//, "");
      const tree = buildTagTree(snapshot.tags);
      const tagId = resolveTag(tree, rawPath);
      if (tagId === null) {
        const model = buildSidebarModel(snapshot, null, false);
        return htmlResponse(
          String(<NotFoundView config={config} model={model} mcpUrl={mcpUrl} siteUrl={siteUrl} />),
          {
            status: 404,
            cacheControl: "no-store",
          },
        );
      }
      const tag = snapshot.tags.find((row) => row.id === tagId);
      const model = buildSidebarModel(snapshot, tagId, false);
      const response = await buildListResponse(c, {
        spec: { kind: "tag", tagId, tagDescription: tag?.description ?? "" },
        snapshot,
        model,
        q: "",
        partial,
        cacheable: canCache,
        config,
        mcpUrl,
        siteUrl,
        sidebarHtml: null,
      });
      if (cacheKey && response.status === 200) cacheSet(cache, cacheKey, response, ctx);
      return canCache && response.status === 200 ? cacheStatus(response, "MISS") : response;
    }

    const model = buildSidebarModel(snapshot, null, spec.kind === "untagged");
    const response = await buildListResponse(c, {
      spec: { kind: spec.kind, q },
      snapshot,
      model,
      q,
      partial,
      cacheable: canCache,
      config,
      mcpUrl,
      siteUrl,
      sidebarHtml: defaultSidebarHtml,
    });
    if (cacheKey && response.status === 200) cacheSet(cache, cacheKey, response, ctx);
    return canCache && response.status === 200 ? cacheStatus(response, "MISS") : response;
  }

  get("/", (c) => {
    const untagged = new URL(c.req.url).searchParams.get("untagged") === "1";
    return handleList(c, { kind: untagged ? "untagged" : "all" });
  });

  get("/tag/:path{.+}", (c) => handleList(c, { kind: "tag" }));

  get("/search", (c) => handleList(c, { kind: "search" }));

  get("/bookmark/:id", async (c) => {
    const url = new URL(c.req.url);
    const { config, cache, ctx } = resolveDeps(c, overrides);
    const id = Number(c.req.param("id"));
    const validId = Number.isInteger(id) && id > 0;
    const fromInfo = sanitizeFrom(url.searchParams.get("from"), c.req.url);
    const canCache =
      c.req.method === "GET" && validId && fromInfo.isDefault && config.pageCacheTtlSeconds > 0;
    const cacheKey = canCache ? canonicalKey(url.origin, `/bookmark/${id}`, { pzz_v: config.version }) : null;
    if (cacheKey) {
      const hit = await cacheGet(cache, cacheKey);
      if (hit) return cachedHit(hit, c.req.raw);
    }

    const snapshot = await sidebarSnapshotFor(c, config, cache, ctx);
    const siteUrl = publicSiteUrl(c, config);
    const mcpUrl = publicMcpUrl(c, config);
    if (!validId) {
      const model = buildSidebarModel(snapshot, null, false);
      return htmlResponse(
        String(<NotFoundView config={config} model={model} mcpUrl={mcpUrl} siteUrl={siteUrl} />),
        {
          status: 404,
          cacheControl: "no-store",
        },
      );
    }
    const tree = buildTagTree(snapshot.tags);
    const item: FullItemRow | null = await loadItem(c.env.DB, id, tree.paths);
    if (!item) {
      const model = buildSidebarModel(snapshot, null, false);
      return htmlResponse(
        String(<NotFoundView config={config} model={model} mcpUrl={mcpUrl} siteUrl={siteUrl} />),
        {
          status: 404,
          cacheControl: "no-store",
        },
      );
    }
    const model = buildSidebarModel(snapshot, item.tag_ids[0] ?? null, false);
    const snapshotJson = await inlineSnapshotFor(c, config, model, snapshot);
    const sidebarHtml =
      item.tag_ids.length === 0
        ? await sidebarHtmlFor(c, config, cache, ctx, snapshot)
        : null;
    const response = htmlResponse(
      String(
        <Layout
          config={config}
          title={`${item.title || item.url} · ${config.siteName}`}
          description={item.description.slice(0, 160) || `Bookmark ${item.url}`}
          model={model}
          snapshot={snapshotJson}
          sidebarHtml={sidebarHtml}
          mcpUrl={mcpUrl}
          siteUrl={siteUrl}
          canonicalPath={`/bookmark/${item.id}`}
          ogType="article"
          ogImagePath={item.has_image ? imageSrc(item) : DEFAULT_OG_IMAGE_PATH}
          ogImageAlt={item.title || item.url || "Bookmark preview"}
          ogImageWidth={item.has_image ? null : undefined}
          ogImageHeight={item.has_image ? null : undefined}
        >
          <DetailView item={item} model={model} from={fromInfo.from} />
        </Layout>,
      ),
      { cacheControl: canCache ? pageCacheControl(config) : "no-store" },
    );
    if (cacheKey && response.status === 200) {
      cacheSet(cache, cacheKey, response, ctx);
      return cacheStatus(response, "MISS");
    }
    return response;
  });

  get("/img/:id", async (c) => {
    const url = new URL(c.req.url);
    const { config, cache, ctx } = resolveDeps(c, overrides);
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return imageNotFoundResponse();

    const rawVersion = url.searchParams.get("v");
    const version = rawVersion ? rawVersion.slice(0, 64) : undefined;
    const canCache = c.req.method === "GET" && config.imageCacheTtlSeconds > 0;
    const cacheKey = canCache ? canonicalKey(url.origin, `/img/${id}`, { v: version }) : null;
    if (cacheKey) {
      const hit = await cacheGet(cache, cacheKey);
      if (hit) return cachedHit(hit, c.req.raw);
    }

    const row = await loadItemImage(c.env.DB, id);
    if (!row?.image) {
      const response = imageNotFoundResponse();
      if (cacheKey) cacheSet(cache, cacheKey, response, ctx);
      return response;
    }
    const key = await imageObjectKey(id, row.image);
    const stored = await getStoredImage(c.env.IMAGES, key, config.imageMaxBytes);
    let response: Response;
    if (stored) {
      response = imageResponseFromObject(
        stored.object,
        stored.contentType,
        imageCacheControl(config),
        c.req.raw,
      );
    } else if (config.imageFetch) {
      try {
        const fetched = await fetchAndStoreImage({
          bucket: c.env.IMAGES,
          key,
          imageUrl: row.image,
          config,
          fetchImpl,
          resolveHost,
        });
        response = imageResponseFromBytes(
          fetched.bytes,
          fetched.contentType,
          `"${fetched.bytesHash.slice(0, 32)}"`,
          imageCacheControl(config),
          c.req.raw,
        );
      } catch {
        response = imageNotFoundResponse();
      }
    } else {
      response = imageNotFoundResponse();
    }
    if (cacheKey) cacheSet(cache, cacheKey, response, ctx);
    if (canCache && response.status === 200) return cacheStatus(response, "MISS");
    return response;
  });

  get("/tags.css", async (c) => {
    const url = new URL(c.req.url);
    const { config, cache, ctx } = resolveDeps(c, overrides);
    const ttl = Math.max(60, config.sidebarCacheTtlSeconds);
    const cacheControl =
      config.pageCacheTtlSeconds > 0
        ? `public, max-age=60, s-maxage=${ttl}, stale-while-revalidate=${ttl * 2}`
        : "no-store";
    const canCache = c.req.method === "GET" && config.pageCacheTtlSeconds > 0;
    const cacheKey = canCache ? canonicalKey(url.origin, "/tags.css", { pzz_v: config.version }) : null;
    if (cacheKey) {
      const hit = await cacheGet(cache, cacheKey);
      if (hit) return cachedHit(hit, c.req.raw);
    }
    const snapshot = await sidebarSnapshotFor(c, config, cache, ctx);
    const css = renderTagPaletteCss(buildTagTree(snapshot.tags));
    const etag = `"${fnv1a(css)}"`;
    if (ifNoneMatchMatches(c.req.header("if-none-match") ?? null, etag)) {
      return new Response(null, {
        status: 304,
        headers: baseHeaders({ ETag: etag, "Cache-Control": cacheControl }),
      });
    }
    const response = new Response(css, {
      status: 200,
      headers: baseHeaders({
        "Content-Type": "text/css; charset=utf-8",
        ETag: etag,
        "Cache-Control": cacheControl,
      }),
    });
    if (cacheKey) cacheSet(cache, cacheKey, response, ctx);
    return canCache ? cacheStatus(response, "MISS") : response;
  });

  async function sendDiscovery(
    c: Context<AppEnv>,
    config: WebConfig,
    cache: CacheLike | null,
    ctx: ExecutionContextLike | undefined,
    path: string,
    contentType: string,
    build: () => string | Promise<string>,
  ): Promise<Response> {
    const origin = new URL(c.req.url).origin;
    const ttl = Math.max(60, config.pageCacheTtlSeconds);
    const cacheControl =
      config.pageCacheTtlSeconds > 0
        ? `public, max-age=0, s-maxage=${ttl}, stale-while-revalidate=${ttl * 2}`
        : "no-store";
    const canCache = c.req.method === "GET" && config.pageCacheTtlSeconds > 0;
    const cacheKey = canCache ? canonicalKey(origin, path, { pzz_v: config.version }) : null;
    if (cacheKey) {
      const hit = await cacheGet(cache, cacheKey);
      if (hit) return cachedHit(hit, c.req.raw);
    }
    const body = await build();
    const etag = `"${fnv1a(body)}"`;
    if (ifNoneMatchMatches(c.req.header("if-none-match") ?? null, etag)) {
      return new Response(null, {
        status: 304,
        headers: baseHeaders({ ETag: etag, "Cache-Control": cacheControl }),
      });
    }
    const response = new Response(body, {
      status: 200,
      headers: baseHeaders({
        "Content-Type": contentType,
        ETag: etag,
        "Cache-Control": cacheControl,
      }),
    });
    if (cacheKey) cacheSet(cache, cacheKey, response, ctx);
    return canCache ? cacheStatus(response, "MISS") : response;
  }

  get("/robots.txt", async (c) => {
    const { config, cache, ctx } = resolveDeps(c, overrides);
    return sendDiscovery(c, config, cache, ctx, "/robots.txt", "text/plain; charset=utf-8", () =>
      renderRobotsTxt(publicSiteUrl(c, config)),
    );
  });

  get("/sitemap.xml", async (c) => {
    const { config, cache, ctx } = resolveDeps(c, overrides);
    return sendDiscovery(
      c,
      config,
      cache,
      ctx,
      "/sitemap.xml",
      "application/xml; charset=utf-8",
      async () => {
        const [snapshot, rows] = await Promise.all([
          sidebarSnapshotFor(c, config, cache, ctx),
          loadSitemapRows(c.env.DB),
        ]);
        const tree = buildTagTree(snapshot.tags);
        const tags = [...tree.paths.values()]
          .sort((a, b) => a.localeCompare(b))
          .map((path) => ({
            path: `/tag/${path
              .split("/")
              .map((segment) => encodeURIComponent(segment))
              .join("/")}`,
          }));
        const items = rows.map((row) => ({
          path: `/bookmark/${row.id}`,
          lastmod: row.updated_at || row.created_at,
        }));
        return renderSitemapXml(publicSiteUrl(c, config), [
          { path: "/" },
          ...tags,
          ...items,
        ]);
      },
    );
  });

  get("/llms.txt", async (c) => {
    const { config, cache, ctx } = resolveDeps(c, overrides);
    return sendDiscovery(c, config, cache, ctx, "/llms.txt", "text/plain; charset=utf-8", async () => {
      const snapshot = await sidebarSnapshotFor(c, config, cache, ctx);
      const model = buildSidebarModel(snapshot, null, false);
      const mainTags = [...model.pinnedRoots, ...model.otherRoots].map((tagId) => ({
        path: model.paths.get(tagId) ?? "",
        description: model.tags.get(tagId)?.description ?? "",
      }));
      const siteUrl = publicSiteUrl(c, config);
      return renderLlmsTxt({
        siteName: config.siteName,
        baseUrl: siteUrl,
        mcpUrl: publicMcpUrl(c, config) ?? `${siteUrl}/mcp`,
        mainTags,
      });
    });
  });

  get("/healthz", () =>
    jsonResponse({ ok: true, service: "pzz-link" }, { cacheControl: "no-store" }),
  );

  app.all("*", async (c) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      return textResponse("Method Not Allowed", { status: 405, extra: { Allow: "GET, HEAD" } });
    }
    const { config, cache, ctx } = resolveDeps(c, overrides);
    const snapshot = await sidebarSnapshotFor(c, config, cache, ctx);
    const model = buildSidebarModel(snapshot, null, false);
    const mcpUrl = publicMcpUrl(c, config);
    const siteUrl = publicSiteUrl(c, config);
    return htmlResponse(
      String(<NotFoundView config={config} model={model} mcpUrl={mcpUrl} siteUrl={siteUrl} />),
      {
        status: 404,
        cacheControl: "no-store",
      },
    );
  });

  return app;
}
