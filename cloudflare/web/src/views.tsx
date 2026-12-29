/** @jsxImportSource hono/jsx */
import type { WebConfig } from "./config.ts";
import type { CompactItemRow, FullItemRow } from "./db.ts";
import type { SidebarModel, TagRow } from "./sidebar.ts";
import { displayHost } from "./url.ts";
import {
  absoluteUrl,
  DEFAULT_OG_IMAGE_HEIGHT,
  DEFAULT_OG_IMAGE_PATH,
  DEFAULT_OG_IMAGE_WIDTH,
} from "./seo.ts";

export const PAGE_SIZE = 50;

export function tagHref(path: string): string {
  return `/tag/${path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
}

export function bookmarkHref(id: number, from: string): string {
  return `/bookmark/${id}?from=${encodeURIComponent(from)}`;
}

export function pageHref(
  basePath: string,
  params: Record<string, string | undefined>,
  page: number,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, value);
  }
  if (page > 1) search.set("page", String(page));
  const query = search.toString();
  return query ? `${basePath}?${query}` : basePath;
}

function TagDot({ tagId }: { tagId: number }) {
  return <span class="tag-dot" data-tag-id={tagId} aria-hidden="true" />;
}

function TagChip({ tagId, path }: { tagId: number; path: string }) {
  return (
    <a class="tag-chip" href={tagHref(path)}>
      <TagDot tagId={tagId} />
      <span>{path}</span>
    </a>
  );
}

function TagBranch({ tagId, model }: { tagId: number; model: SidebarModel }) {
  const tag = model.tags.get(tagId) as TagRow;
  const path = model.paths.get(tagId) ?? tag.title;
  const childIds = model.children.get(tagId) ?? [];
  const count = model.counts.get(tagId) ?? 0;
  const isActive = model.activeTagId === tagId;
  const link = (
    <a
      class={`tag-link${isActive ? " is-active" : ""}${count === 0 ? " is-empty" : ""}`}
      href={tagHref(path)}
      aria-current={isActive ? "page" : undefined}
    >
      <span class="tag-label">
        <TagDot tagId={tagId} />
        <span class="tag-title">{tag.title}</span>
      </span>
      <span class="count">{count}</span>
    </a>
  );

  if (childIds.length === 0) {
    return <li class="tag-item">{link}</li>;
  }
  return (
    <li class="tag-item tag-branch">
      <details data-tag-id={tagId} open={model.openIds.has(tagId)}>
        <summary class="tag-summary">{link}</summary>
        <ul class="tag-children">
          {childIds.map((childId) => (
            <TagBranch key={childId} tagId={childId} model={model} />
          ))}
        </ul>
      </details>
    </li>
  );
}

function SidebarContent({ model, siteName }: { model: SidebarModel; siteName: string }) {
  return (
    <>
      <nav class="sidebar-nav">
        <ul class="nav-root">
          <li>
            <a
              class={`nav-link${model.activeTagId === null && !model.untaggedActive ? " is-active" : ""}`}
              href="/"
              aria-current={
                model.activeTagId === null && !model.untaggedActive ? "page" : undefined
              }
            >
              <span class="tag-title">All</span>
              <span class="count">{model.totalItems}</span>
            </a>
          </li>
          <li>
            <a
              class={`nav-link${model.untaggedActive ? " is-active" : ""}`}
              href="/?untagged=1"
              aria-current={model.untaggedActive ? "page" : undefined}
            >
              <span class="tag-title">Untagged</span>
              <span class="count">{model.untaggedCount}</span>
            </a>
          </li>
        </ul>

        {model.pinnedRoots.length > 0 && (
          <section class="nav-group">
            <h2 class="nav-label">Pinned</h2>
            <ul class="tag-tree">
              {model.pinnedRoots.map((tagId) => (
                <TagBranch key={tagId} tagId={tagId} model={model} />
              ))}
            </ul>
          </section>
        )}

        <section class="nav-group">
          <h2 class="nav-label">Categories</h2>
          {model.otherRoots.length === 0 ? (
            <p class="nav-empty">No categories</p>
          ) : (
            <ul class="tag-tree">
              {model.otherRoots.map((tagId) => (
                <TagBranch key={tagId} tagId={tagId} model={model} />
              ))}
            </ul>
          )}
        </section>
      </nav>
      <div class="sidebar-foot">
        <span>{siteName}</span>
        <span>Read only</span>
      </div>
    </>
  );
}

function Sidebar({
  model,
  siteName,
  html,
}: {
  model: SidebarModel;
  siteName: string;
  html?: string | null;
}) {
  if (html) {
    return (
      <aside
        id="sidebar"
        class="sidebar"
        aria-label="Categories"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }
  return (
    <aside id="sidebar" class="sidebar" aria-label="Categories">
      <SidebarContent model={model} siteName={siteName} />
    </aside>
  );
}

/** Pre-rendered inner HTML of the default sidebar (no active tag), cacheable. */
export function renderSidebarHtml(model: SidebarModel, siteName: string): string {
  return String(<SidebarContent model={model} siteName={siteName} />);
}

type ClientTag = [number, string, string, number, string, number, string];
type ClientItem = [
  number,
  string,
  string,
  string,
  string,
  string | null,
  string | null,
  0 | 1,
  number[],
];

export type SnapshotItem = {
  id: number;
  title: string;
  description: string;
  url: string;
  comments: string;
  image: string;
  created_at: string | null;
  updated_at: string | null;
  tags: number[];
};

/**
 * Compact collection data for the existing `public/app.js` instant UI. Only
 * emitted when `INSTANT_UI=inline` and the collection is below the threshold.
 * It is inert data inside a `<template>` (not executable script), so the
 * strict CSP stays intact.
 */
export function clientBootstrap(
  model: SidebarModel,
  items: SnapshotItem[],
  siteName: string,
): string {
  const tags: ClientTag[] = [...model.tags.values()].map((tag) => [
    tag.id,
    tag.title,
    tag.color,
    tag.parent,
    model.paths.get(tag.id) ?? tag.title,
    tag.pinned,
    tag.description,
  ]);
  const rows: ClientItem[] = items.map((item) => [
    item.id,
    item.title,
    item.description,
    item.url,
    item.comments,
    item.created_at,
    item.updated_at,
    item.image ? 1 : 0,
    item.tags,
  ]);
  return JSON.stringify({ siteName, tags, items: rows });
}

function McpDialog({ mcpUrl }: { mcpUrl: string }) {
  const config = JSON.stringify({ mcpServers: { pzz_link: { url: mcpUrl } } }, null, 2);
  const agentPrompt = [
    "Set up and use the pzz-link MCP server.",
    "",
    `Endpoint: ${mcpUrl}`,
    "Transport: Streamable HTTP",
    "Authentication: none (public read-only)",
    "",
    'If you can configure MCP servers, add it as "pzz_link" and use its read-only tools to search and browse my bookmarks: search_bookmarks, list_bookmarks, get_bookmark, list_tags, get_tag, collection_stats, find_duplicates, export_bookmarks.',
    "",
    "Do not attempt writes or request a private token: this endpoint is read-only.",
  ].join("\n");
  return (
    <dialog id="mcp-dialog" class="mcp-dialog" aria-labelledby="mcp-dialog-title">
      <div class="mcp-dialog-head">
        <h2 id="mcp-dialog-title" class="mcp-dialog-title">
          Add MCP
        </h2>
        <form method="dialog">
          <button type="submit" class="mcp-close-btn" aria-label="Close">
            Close
          </button>
        </form>
      </div>
      <p class="mcp-dialog-desc">
        Paste the setup prompt into your agent, or copy the JSON config for an MCP client. The
        endpoint is public and read-only.
      </p>
      <div class="mcp-tabs" role="tablist" aria-label="MCP setup options">
        <button
          type="button"
          class="mcp-tab is-active"
          id="mcp-tab-agent"
          role="tab"
          aria-selected="true"
          aria-controls="mcp-panel-agent"
          tabIndex={0}
          data-mcp-tab="agent"
        >
          Setup to agent
        </button>
        <button
          type="button"
          class="mcp-tab"
          id="mcp-tab-config"
          role="tab"
          aria-selected="false"
          aria-controls="mcp-panel-config"
          tabIndex={-1}
          data-mcp-tab="config"
        >
          Config
        </button>
      </div>
      <section
        class="mcp-panel"
        id="mcp-panel-agent"
        role="tabpanel"
        aria-labelledby="mcp-tab-agent"
        data-mcp-panel="agent"
      >
        <pre class="mcp-config mcp-prompt" id="mcp-agent-prompt" tabIndex={0}>
          <code>{agentPrompt}</code>
        </pre>
        <div class="mcp-dialog-actions">
          <button
            type="button"
            class="mcp-copy-btn"
            data-mcp-copy="agent"
            data-copy-target="mcp-agent-prompt"
          >
            Copy prompt
          </button>
          <span class="mcp-copy-status" role="status" aria-live="polite" data-mcp-copy-status />
        </div>
      </section>
      <section
        class="mcp-panel"
        id="mcp-panel-config"
        role="tabpanel"
        aria-labelledby="mcp-tab-config"
        data-mcp-panel="config"
        hidden={true}
      >
        <pre class="mcp-config" id="mcp-config" tabIndex={0}>
          <code>{config}</code>
        </pre>
        <div class="mcp-dialog-actions">
          <button
            type="button"
            class="mcp-copy-btn"
            data-mcp-copy="config"
            data-copy-target="mcp-config"
          >
            Copy config
          </button>
          <span class="mcp-copy-status" role="status" aria-live="polite" data-mcp-copy-status />
        </div>
      </section>
    </dialog>
  );
}

export function Layout({
  config,
  title,
  description,
  model,
  snapshot = null,
  sidebarHtml = null,
  mcpUrl,
  siteUrl,
  canonicalPath = "/",
  robots = "index, follow",
  ogType = "website",
  ogImagePath = DEFAULT_OG_IMAGE_PATH,
  ogImageAlt,
  ogImageWidth = DEFAULT_OG_IMAGE_WIDTH,
  ogImageHeight = DEFAULT_OG_IMAGE_HEIGHT,
  children,
}: {
  config: WebConfig;
  title: string;
  description: string;
  model: SidebarModel;
  snapshot?: string | null;
  sidebarHtml?: string | null;
  mcpUrl: string | null;
  siteUrl: string;
  canonicalPath?: string | null;
  robots?: string;
  ogType?: "website" | "article";
  ogImagePath?: string;
  ogImageAlt?: string;
  ogImageWidth?: number | null;
  ogImageHeight?: number | null;
  children: unknown;
}) {
  const canonicalUrl = canonicalPath === null ? null : absoluteUrl(siteUrl, canonicalPath);
  const imageUrl = absoluteUrl(siteUrl, ogImagePath);
  const imageAlt = ogImageAlt ?? `${config.siteName} — IT watch`;
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="description" content={description} />
        <meta name="robots" content={robots} />
        {canonicalUrl && <link rel="canonical" href={canonicalUrl} />}
        <meta property="og:site_name" content={config.siteName} />
        <meta property="og:type" content={ogType} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        {canonicalUrl && <meta property="og:url" content={canonicalUrl} />}
        <meta property="og:image" content={imageUrl} />
        <meta property="og:image:alt" content={imageAlt} />
        {ogImageWidth ? <meta property="og:image:width" content={String(ogImageWidth)} /> : null}
        {ogImageHeight ? <meta property="og:image:height" content={String(ogImageHeight)} /> : null}
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={title} />
        <meta name="twitter:description" content={description} />
        <meta name="twitter:image" content={imageUrl} />
        <meta name="twitter:image:alt" content={imageAlt} />
        <meta name="color-scheme" content="light dark" />
        <title>{title}</title>
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="sitemap" type="application/xml" href="/sitemap.xml" />
        <link rel="alternate" type="text/plain" href="/llms.txt" title="llms.txt" />
        <script src="/theme.js"></script>
        <link
          rel="preload"
          href="/fonts/Geist-Variable.woff2"
          as="font"
          type="font/woff2"
          crossorigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/GeistSerifVF.woff2"
          as="font"
          type="font/woff2"
          crossorigin="anonymous"
        />
        <link rel="stylesheet" href="/style.css" />
        <link rel="stylesheet" href="/tags.css" />
      </head>
      <body>
        <a class="skip-link" href="#main">
          Skip to content
        </a>
        <header class="topbar">
          <button
            class="menu-btn"
            id="menu-btn"
            type="button"
            aria-controls="sidebar"
            aria-expanded="false"
            aria-label="Open categories"
          >
            Menu
          </button>
          <div class="brand-wrap">
            <a class="brand" href="/">
              {config.siteName}
            </a>
            <span class="brand-sub">bookmarks</span>
          </div>
          <div class="topbar-actions">
            {mcpUrl !== null && (
              <button
                type="button"
                class="mcp-add-btn"
                data-mcp-open
                aria-haspopup="dialog"
                aria-controls="mcp-dialog"
              >
                Add MCP
              </button>
            )}
            <button class="theme-btn" id="theme-btn" type="button" aria-label="Toggle color theme">
              <span aria-hidden="true">◐</span>
              <span class="theme-label">Theme</span>
            </button>
          </div>
        </header>
        <div class="shell">
          <Sidebar model={model} siteName={config.siteName} html={sidebarHtml} />
          <div class="scrim" id="scrim" aria-hidden="true"></div>
          <main id="main" class="main" tabindex={-1}>
            {children}
          </main>
        </div>
        {mcpUrl !== null ? <McpDialog mcpUrl={mcpUrl} /> : null}
        {snapshot ? <template id="pzz-data">{snapshot}</template> : null}
        <script src="/app.js" defer></script>
      </body>
    </html>
  );
}

export function SearchForm({ query = "" }: { query?: string }) {
  return (
    <search>
      <form class="search-form" action="/search" method="get">
        <label class="visually-hidden" for="q">
          Search
        </label>
        <input
          class="search-input"
          id="q"
          type="search"
          name="q"
          value={query}
          placeholder="Search bookmarks…"
          autocomplete="off"
          spellcheck={false}
        />
        <button class="search-btn" type="submit">
          Search
        </button>
      </form>
    </search>
  );
}

function truncate(text: string, max = 180): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** Compact list row plus the image URL needed to render a Faved-style thumbnail. */
export type ListItem = CompactItemRow;

/**
 * Versioned image URL. `updated_at` changes on MCP updates, which busts the
 * browser cache that the 24h `/img/:id` response would otherwise keep.
 */
export function imageSrc(item: {
  id: number;
  updated_at?: string | null;
  created_at?: string | null;
}): string {
  const version = item.updated_at || item.created_at;
  return version ? `/img/${item.id}?v=${encodeURIComponent(version)}` : `/img/${item.id}`;
}

function ImageFallback() {
  return (
    <svg
      class="image-fallback-icon"
      viewBox="0 0 16 16"
      width="18"
      height="18"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" />
      <circle cx="5.5" cy="6" r="1.2" fill="currentColor" />
      <path
        d="M2.5 11.5 6 8l2.5 2.2L10.5 8l3 3.5"
        fill="none"
        stroke="currentColor"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

export function BookmarkRow({
  item,
  model,
  from,
}: {
  item: ListItem;
  model: SidebarModel;
  from: string;
}) {
  const host = displayHost(item.url) || item.url;
  const date = item.created_at?.slice(0, 10) ?? "";
  const description = truncate(item.description);
  return (
    <li class="item">
      {item.has_image && (
        <a
          class="item-thumb"
          href={bookmarkHref(item.id, from)}
          tabIndex={-1}
          aria-label={`Open ${item.title || item.url}`}
        >
          <img
            class="item-thumb-img"
            src={imageSrc(item)}
            alt=""
            width={88}
            height={56}
            loading="lazy"
            decoding="async"
          />
          <span class="item-thumb-fallback" aria-hidden="true">
            <ImageFallback />
          </span>
        </a>
      )}
      <div class="item-body">
        <div class="item-head">
          <a class="item-title" href={bookmarkHref(item.id, from)}>
            {item.title || item.url}
          </a>
          {date && <time class="item-date">{date}</time>}
        </div>
        <div class="item-meta">
          <span class="item-host">{host}</span>
          {item.tag_ids.map((tagId, index) => {
            const path = model.paths.get(tagId) ?? String(tagId);
            return <TagChip key={tagId} tagId={tagId} path={item.tag_paths[index] ?? path} />;
          })}
        </div>
        {description && <p class="item-desc">{description}</p>}
      </div>
    </li>
  );
}

export function BookmarkList({
  items,
  model,
  from,
  emptyText = "No bookmarks here.",
}: {
  items: ListItem[];
  model: SidebarModel;
  from: string;
  emptyText?: string;
}) {
  if (items.length === 0) {
    return <p class="empty">{emptyText}</p>;
  }
  return (
    <ol class="items">
      {items.map((item) => (
        <BookmarkRow key={item.id} item={item} model={model} from={from} />
      ))}
    </ol>
  );
}

export function LoadMore({ nextHref, remaining }: { nextHref: string | null; remaining: number }) {
  if (!nextHref) return null;
  const label = remaining > 0 ? ` (${remaining} more)` : "";
  return (
    <div class="load-more" data-load-more>
      <a class="load-more-btn" href={nextHref} rel="next" data-load-more-link>
        Load more{label}
      </a>
      <p class="load-more-status" role="status" aria-live="polite" data-load-more-status />
    </div>
  );
}

export function ListHeader({
  heading,
  meta,
  description,
  query,
}: {
  heading: string;
  meta: string;
  description?: string;
  query?: string;
}) {
  return (
    <header class="page-head">
      <h1 class="page-title">{heading}</h1>
      <p class="page-meta">{meta}</p>
      {description && <p class="page-desc">{description}</p>}
      <SearchForm query={query} />
    </header>
  );
}

export function DetailView({
  item,
  model,
  from,
}: {
  item: FullItemRow;
  model: SidebarModel;
  from: string;
}) {
  const host = displayHost(item.url) || item.url;
  return (
    <article class="detail">
      <a class="back" href={from}>
        ← Back
      </a>
      <h1 class="detail-title">{item.title || item.url}</h1>
      <div class="detail-meta">
        <a class="detail-host" href={item.url} target="_blank" rel="noopener noreferrer">
          {host} ↗
        </a>
        {item.created_at && <time class="item-date">{item.created_at.slice(0, 10)}</time>}
      </div>
      {item.tag_ids.length > 0 && (
        <div class="detail-tags">
          {item.tag_ids.map((tagId, index) => {
            const path = model.paths.get(tagId) ?? String(tagId);
            return <TagChip key={tagId} tagId={tagId} path={item.tag_paths[index] ?? path} />;
          })}
        </div>
      )}
      <p class="detail-actions">
        <a class="open-btn" href={item.url} target="_blank" rel="noopener noreferrer">
          Open link ↗
        </a>
      </p>
      {item.image && (
        <figure class="detail-image">
          <img
            class="detail-img"
            src={imageSrc(item)}
            alt={`Preview of ${item.title || host}`}
            width={1200}
            height={750}
            loading="lazy"
            decoding="async"
          />
          <div class="detail-image-fallback">
            <ImageFallback />
            <span>Preview unavailable</span>
          </div>
        </figure>
      )}
      {item.description && (
        <section class="detail-section">
          <h2 class="section-label">Description</h2>
          <p class="prose">{item.description}</p>
        </section>
      )}
      {item.comments && (
        <section class="detail-section">
          <h2 class="section-label">Notes</h2>
          <p class="prose">{item.comments}</p>
        </section>
      )}
      {!item.description && !item.comments && <p class="empty">No description.</p>}
    </article>
  );
}

export function NotFoundView({
  config,
  model,
  mcpUrl,
  siteUrl,
}: {
  config: WebConfig;
  model: SidebarModel;
  mcpUrl: string | null;
  siteUrl: string;
}) {
  return (
    <Layout
      config={config}
      title={`Not found · ${config.siteName}`}
      description="Page not found"
      model={model}
      mcpUrl={mcpUrl}
      siteUrl={siteUrl}
      canonicalPath={null}
      robots="noindex, follow"
    >
      <article class="detail">
        <h1 class="detail-title">Not found</h1>
        <p class="prose">This bookmark or category does not exist.</p>
        <p>
          <a class="open-btn" href="/">
            Back to bookmarks
          </a>
        </p>
      </article>
    </Layout>
  );
}
