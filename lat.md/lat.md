# pzz-link

A single Bun/TypeScript process serving the pzz-link read-only bookmark viewer and private/public pzz-link MCP servers over one existing bookmark SQLite database (Faved schema).

The server always opens the Faved `faved.db` with a `readonly` + `query_only` connection for the web app and the public MCP. It opens a read-write connection (and enables WAL) only when the private MCP is enabled (`PZZ_LINK_MCP_ENABLED=true`, `PZZ_LINK_MCP_PORT > 0`) and `PZZ_LINK_MCP_ENABLE_WRITE=true`; otherwise every surface shares the read-only connection. The website never mutates the collection; the private MCP is the only write path. See [[docs/adr/0001-read-only-viewer-shared-sqlite.md]], [[docs/adr/0002-mcp-contract-parity.md]], [[docs/adr/0003-web-ssr-minimal-ui.md]], [[docs/adr/0004-geist-typography.md]], [[docs/adr/0005-pzz-link-identity-and-images.md]], [[docs/adr/0006-audit-hardening.md]], [[docs/adr/0007-public-and-private-mcp.md]], [[docs/adr/0008-client-side-instant-ui.md]] and [[docs/adr/0009-categorical-tag-colors.md]].

## Composition

`startServers` wires configuration, database connections, the viewer and the enabled MCP apps, then binds each enabled port independently.

[[src/server.ts#startServers]] starts the viewer only when `UI_PORT > 0`, the private MCP only when `PZZ_LINK_MCP_ENABLED=true && PZZ_LINK_MCP_PORT > 0`, and the public MCP only when `PZZ_LINK_MCP_PUBLIC_ENABLED=true && PZZ_LINK_MCP_PUBLIC_PORT > 0`; it refuses colliding MCP ports. [[src/server.ts#openDatabases]] opens the writer and enables WAL only when the private MCP is active and `PZZ_LINK_MCP_ENABLE_WRITE=true`; the viewer, public MCP and write-disabled private MCP share the read-only reader. It validates that `items`, `tags` and `items_tags` exist before serving. `loadConfig` in [[src/config.ts#loadConfig]] is the single place that parses environment variables (`PZZ_LINK_*`, with legacy `FAVED_*` fallbacks) and rejects malformed values, including missing token requirements at server start. `scripts/init-db.ts#initBookmarkDatabase` (via `bun run db:init`) can create an empty Faved-compatible database for a fresh self-host; `.agents/skills/pzz-link-setup/SKILL.md` is the operator configuration checklist.

## Data ownership

The Faved schema is kept untouched: `items`, `tags`, `items_tags` and `users`. WAL mode is enabled only when the write-enabled private MCP connection is opened.

`loadCollection` in [[src/domain/collection.ts#loadCollection]] builds an immutable snapshot inside a read transaction (consistent items, tags and links): items newest-first (`id DESC`), tags, computed tag paths and children sorted by title. URL and image fields are read raw from SQLite; normalisation for comparison lives in [[src/domain/url.ts#normalizeUrl]]. Deliberately, pzz-link does not reproduce Faved PHP's `urldecode()` of URL fields.

## Bookmarks

Bookmark read and write behaviour lives in `src/domain/items.ts`; every write runs inside a transaction through `withTransaction`, which rejects async or promise-returning callbacks.

- Filtering and ordering: [[src/domain/items.ts#filterItems]], [[src/domain/items.ts#sortItems]], [[src/domain/items.ts#listBookmarks]], [[src/domain/items.ts#searchBookmarks]].
- Reading: [[src/domain/items.ts#getBookmark]] resolves by id or normalised URL (newest item wins when duplicates share a URL).
- Writing: [[src/domain/items.ts#addBookmark]] (metadata preview, dedupe policy re-checked inside the insert transaction after the metadata await, tag resolution), [[src/domain/items.ts#updateBookmark]] (re-reads the row inside the transaction, tags replaced only when provided; clearing the image removes its cache directory), [[src/domain/items.ts#deleteBookmarks]] (dry run by default), [[src/domain/items.ts#tagBookmarks]] (exactly one of add/remove/replace).
- An add or update touches `updated_at` using Faved's local `YYYY-MM-DD HH:MM:SS` format; newly inserted rows only set `created_at`, like Faved's ItemCreator.

## Tags

Tag trees, case-insensitive path resolution, subtree filtering, writes and count queries live in `src/domain/tags.ts`.

[[src/domain/collection.ts#resolveTagRef]] is the pure resolver: numeric ids, full paths, or unique bare titles; ambiguous bare titles raise `ambiguous`. Write helpers accept missing paths via [[src/domain/tags.ts#resolveTagForWrite]] and [[src/domain/tags.ts#createTagPathInDb]], which reuse existing siblings case-insensitively. [[src/domain/tags.ts#createTag]], [[src/domain/tags.ts#updateTag]] and [[src/domain/tags.ts#deleteTag]] implement the tool semantics; moving a tag under itself or a descendant, or renaming to a colliding sibling, is refused. [[src/domain/tags.ts#listTagsQuery]] keeps the legacy count rule (sum of direct per-tag counts), while the sidebar uses distinct bookmarks per subtree.

## Search, stats and duplicates

Search ranks title matches above description and URL matches; stats and duplicate detection operate on the same snapshot.

[[src/domain/stats.ts#pzzLinkStatus]] reports counts, version, write capability and role; [[src/domain/stats.ts#collectionStats]] reports totals, top-level folder counts (per tag assignment), top 15 domains (stable tie order) and duplicate URL groups; [[src/domain/stats.ts#findDuplicates]] groups by normalised URL and can add title-similarity pairs (LCS ratio ≥ 0.92).

## MCP contract

[[src/mcp/server.ts#createMcpServer]] exposes the server name **pzz-link MCP** in private (18 tools) and optional public read-only (9 data tools) modes.

The private mode registers [[src/mcp/server.ts#MCP_TOOL_NAMES]] and requires `PZZ_LINK_MCP_TOKEN`; the public mode registers only [[src/mcp/server.ts#MCP_PUBLIC_TOOL_NAMES]] (no write tools, no `fetch_url_metadata`), requires no token, receives only the `query_only` reader and reports `write_enabled:false`/`role:"reader"`. Input schemas and envelopes stay compatible with existing MCP clients.

Every tool returns `{ok:true, data}` or `{ok:false, code, message, details?}` as both JSON text content and `structuredContent`. Domain errors are normal tool results; the write gate `requireWrite` produces `code:"write_disabled"`. [[src/mcp/http.ts#createMcpHttpApp]] mounts `/mcp` on Streamable HTTP in stateful session mode (`Mcp-Session-Id`), validates the bearer token in constant time on every private request, serves public requests without authentication, exposes health services `pzz-link-mcp` (private) / `pzz-link-mcp-public` (public), and never mounts an MCP app on the public viewer port.


## Web viewer

The viewer is a server-rendered Hono JSX app with no client framework and no mutation routes; copy is English and type follows ADR 0004. The brand is pzz-link; list rows show versioned thumbnails.

[[src/web/app.tsx#createWebApp]] serves only GET/HEAD pages and static assets: `/`, `/?untagged=1`, `/tag/<path>`, `/search?q=`, `/bookmark/<id>?from=…`, `/img/<id>`, `/tags.css`, `/robots.txt`, `/sitemap.xml`, `/llms.txt` and `/healthz`. Any other method answers `405` with `Allow: GET, HEAD`; unknown pages return the 404 view. List routes render the first 50 rows plus a `Load more` link; `?page=N` remains a no-JS/deep-link fallback, while `?partial=1` returns a JSON `{html,next}` fragment used by `app.js` to append rows as the reader scrolls. Text responses (HTML, JSON, CSS, JS) are gzip-compressed when the request accepts gzip. The `from` back-link is resolved with WHATWG `URL` against the request origin and accepted only when same-origin, then emitted as path, query and hash only (blocks `//host`, `/\host` and external schemes). [[src/web/views.tsx#buildSidebarModel]] computes distinct subtree counts, pinned roots first and open ancestors. Tag dots use the generated categorical palette from `src/web/tag-palette.ts` (keyed by `data-tag-id`, served as external `/tags.css` to respect the CSP): root hues are evenly spaced in OKLCH, child sectors subdivide their parent's sector, depth adjusts lightness, and each color is emitted in light/dark pairs ([[docs/adr/0009-categorical-tag-colors.md]]). The stored Faved `tags.color` field stays untouched for MCP compatibility. [[src/web/views.tsx#imageSrc]] adds `?v=<updated_at>` to `/img/:id`; list thumbnails (`ListItem`) and the 16:9 detail preview fall back to an inline placeholder when an image fails. Pages emit canonical URLs, Open Graph/Twitter metadata and a default `public/og-default.png` card (bookmark pages with an image use `/img/:id`), with `noindex, follow` on search/untagged/404 views; `/robots.txt` allows crawling, `/sitemap.xml` lists home/tags/bookmarks, and `/llms.txt` summarizes the site, public MCP endpoint and root categories (ADR 0010). Security headers and the strict CSP are set in `createWebApp`; scripts are external only (`theme.js`, `app.js`); no RSS feed or inline JSON-LD.

Every page also embeds an inert collection snapshot in `<template id="pzz-data">` via `clientBootstrap` so `app.js` can progressively enhance `/`, `/?untagged=1`, `/tag/<path>` and `/search?q=`: search filters and ranks locally on every `input` event, category links and tag chips swap lists without a document navigation, URL/history stays in sync, and infinite scroll appends local pages. Search scoring and row markup mirror the SSR code; without JavaScript the same routes render normally. The locked browser proof is `bench/instant-ui/run.sh` (see [[docs/adr/0008-client-side-instant-ui.md]]).

## Cloudflare Workers deployment

`cloudflare/` deploys the same viewer and MCP surfaces on Cloudflare Workers with D1, R2 and Workers Assets.

A single Worker (`cloudflare/src/index.ts`) serves `/healthz`, public `/mcp` (9 read-only tools), private `/mcp-private` (bearer token, 18 tools, write gate) and the D1-backed viewer (`cloudflare/web/src/app.tsx`). Pages use targeted D1 queries, edge cache and pre-rendered sidebar HTML; images live in a private R2 bucket. `cloudflare/web/src/views.tsx` renders the `Add MCP` dialog with the public `/mcp` URL. When `INSTANT_UI=off` (no inline snapshot), `public/app.js` performs debounced server-backed live search against `/search?q=…&partial=1` and updates rows, metadata and URL without reload; the Bun viewer keeps instant local search from its snapshot. Keep SSR/client search scoring and row markup in parity.

## Import and export

Export is read-only; imports are transactional and validate formats, sizes and source names before touching rows.

[[src/domain/import-export.ts#exportBookmarks]] emits canonical JSON (version 1), CSV (CRLF, Python-compatible quoting) or Markdown grouped by first root tag. [[src/domain/import-export.ts#importBookmarks]] accepts base64 content (or a local path only when allowed), and handles Netscape HTML folders and `TAGS` attributes, Pocket ZIP (collections JSON, CSV, status, notes, epoch timestamps) and canonical JSON. Every format returns `{imported, skipped, tags}`.

## Security boundaries

Outbound network access and write authorisation are centralised so no route can bypass them.

- SSRF: [[src/domain/ssrf.ts#isPublicIp]] classifies IPv4/IPv6 ranges; [[src/domain/ssrf.ts#assertPublicHttpUrl]] resolves hosts and requires all addresses public; [[src/domain/ssrf.ts#fetchPublic]] validates each redirect hop (max 5) with a total timeout; response bodies are read with byte limits. The residual DNS-rebinding window is documented in `SECURITY.md`.
- Metadata: [[src/domain/metadata.ts#extractMetadata]] mirrors Faved's precedence (`og:title` → `<title>`, `og:description` → meta description, `og:image` → `twitter:image` → first `<img src>`); [[src/domain/metadata.ts#fetchMetadata]] errors when none of the three fields exist.
- Images: [[src/domain/images.ts#detectImageType]] accepts only PNG, JPEG, GIF, WebP, AVIF, BMP and TIFF by magic bytes (never by URL or extension; SVG is rejected); [[src/domain/images.ts#getOrFetchImage]] serves from or writes to the existing cache layout via a UUID temporary file and atomic rename; failed or oversized fetches return 404 to the viewer, which shows its placeholder.
- File import paths require `PZZ_LINK_MCP_ALLOW_LOCAL_PATHS=true` (legacy `FAVED_` fallback accepted); ZIP expansion is bounded.

## Tests

Tests are offline: they build temporary bookmark databases and never contact real networks.

- `tests/config.test.ts` verifies pzz-link defaults, private/public MCP switches and ports, port collision rejection, `PZZ_LINK_*` precedence, legacy `FAVED_*` fallbacks and invalid values.
- `tests/domain.test.ts` covers URL normalisation, SSRF IP classification, image type detection (including BMP/TIFF and SVG rejection), metadata extraction, tag queries/writes, bookmark queries/writes, stats/duplicates, exports and all import formats.
- `tests/mcp.test.ts` drives the MCP servers with the official SDK client and raw fetch: `pzz-link MCP` name, private token/session errors, SSE + `Mcp-Session-Id`, the 18-tool private list and the 9-tool public read-only allowlist, no-token public access, rejection of public write tool calls, read and write flows, write-disabled mode and import policy.
- `tests/web.test.ts` checks pzz-link titles, SEO/canonical/OG metadata, discovery endpoints (`robots.txt`, `sitemap.xml`, `llms.txt`), sidebar tree, generated tag color CSS route, list thumbnails and fallback markup, versioned image URLs, detail/search/tag routes, infinite-scroll partial fragments and `?page=` fallback, image cache serving, security headers, external-only scripts, `from` same-origin sanitising and the 405 guarantee on every route; `tests/tag-palette.test.ts` covers root hue spacing, child sectors, deterministic light/dark colors and 3:1 contrast. Cloudflare tests live under `cloudflare/` (`cd cloudflare && bun test`): D1 queries/migrations, Worker routing, public/private MCP, viewer HTML/parity, cache headers, live-search partial metadata and the `Add MCP` dialog.
- `tests/server.test.ts` verifies SQLite connection modes: viewer-only, private-MCP-disabled, public-MCP-only and write-disabled deployments open no writer and keep the database read-only; write-enabled private MCP opens WAL and a readonly reader.
- `tests/init-db.test.ts` checks `bun run db:init` schema creation, read-only opening and refusal to overwrite existing databases.
- `tests/domain.property.test.ts` (property-based), `tests/mcp-db.tear.ts` (Tear concurrent model) and `tests/add-bookmark.tla.ts` (TLA-ts interleaving model) cover URL normalisation idempotence and the concurrent `add_bookmark` dedupe invariant.
