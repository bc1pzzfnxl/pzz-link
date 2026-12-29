# Glossary

Shared vocabulary for pzz-link (package `pzz-link`). Code, issues, docs and agent skills should use these terms consistently.

| Term | Meaning |
|---|---|
| **pzz-link** | The product: a light, read-only bookmark viewer plus integrated private and optional public MCP servers, built with Bun, Hono and SQLite. Repository/package name `pzz-link`, displayed name `pzz-link`. |
| **pzz-link MCP** | The MCP surfaces embedded in pzz-link (Streamable HTTP, stateful sessions). Advertised server name: `pzz-link MCP`. |
| **Private MCP** | Read/write endpoint (`PZZ_LINK_MCP_ENABLED`, `PZZ_LINK_MCP_PORT` default 8090, bearer token `PZZ_LINK_MCP_TOKEN` required, 18 tools). Writes require `PZZ_LINK_MCP_ENABLE_WRITE=true`. |
| **Public MCP** | Optional read-only endpoint (`PZZ_LINK_MCP_PUBLIC_ENABLED=false` by default, `PZZ_LINK_MCP_PUBLIC_PORT` default 8091, no token). Exposes only `MCP_PUBLIC_TOOL_NAMES` (9 read data tools), uses the `query_only` reader, and never exposes write tools or `fetch_url_metadata`. |
| **Bookmark / item** | A row in `items`: title, description, URL, comments/notes, image URL and timestamps. "Bookmark" is the user-facing word; "item" is the database/MCP word (`items`, `item_id`). |
| **Tag / folder** | A row in `tags`. Tags are presented as folders; both words refer to the same record. |
| **Tag path** | Slash-joined titles from a root tag to a tag, e.g. `Dev/Tooling/DB`. Paths are resolved case-insensitively. |
| **Root tag** | A tag with `parent = 0`. |
| **Pinned tag** | A tag with `pinned = 1`; pinned root tags get their own "Pinned" section in the viewer sidebar. |
| **Tag subtree** | A tag plus all of its descendants. Filtering by a tag includes its whole subtree by default. |
| **Collection snapshot** | `loadCollection()` result: all items (newest first), tags, computed paths and sorted child lists. Read helpers operate on a snapshot. |
| **Viewer** | The public, strictly read-only SSR web app on `UI_PORT`. It never exposes a mutation method. |
| **Client snapshot** | Inert collection JSON embedded in `<template id="pzz-data">` on viewer pages; `app.js` uses it for local live search, category switching and local infinite scroll while keeping SSR routes and no-JS fallbacks. |
| **Tag color** | Viewer-generated categorical dot color keyed by tag id via external `/tags.css` (OKLCH hues for roots, subfolder variants in the parent sector, light/dark pairs). Stored Faved `tags.color` remains untouched in SQLite and MCP. |
| **Discovery endpoints** | Public read-only routes `/robots.txt`, `/sitemap.xml` and `/llms.txt` (plus per-page canonical/Open Graph metadata and `/og-default.png`) used by crawlers and agents; no RSS feed. |
| **Thumbnail** | The bookmark image shown beside list rows (88×56 px desktop, 64×48 px mobile), served through `/img/:id?v=<updated_at>`. Shows a dashed placeholder if loading fails; omitted when `image` is empty. |
| **Viewer detail preview** | The 16:9 bookmark image on the bookmark page, with a "Preview unavailable" placeholder on error. |
| **Write gate** | `PZZ_LINK_MCP_ENABLE_WRITE` on the private MCP. When false, all write tools return `{ok:false, code:"write_disabled"}` and `pzz_link_status` reports `role:"reader"`; the public MCP always reports the same read-only status. |
| **Dry run** | Default mode of destructive tools (`delete_bookmarks`, `delete_tag`): report what would happen without mutating. |
| **Status tool** | `pzz_link_status`: reports version, mode, item/tag counts and latency (renamed from `faved_status`). |
| **Tool contract** | The 18 private tool names, input schemas, `{ok, data}` / `{ok:false, code, message, details?}` envelope and transport behaviour (Streamable HTTP, `Mcp-Session-Id`, SSE/JSON negotiation, private bearer auth). Public MCP uses the 9-tool read allowlist subset. |
| **Legacy env aliases** | Old `FAVED_*` environment variable names read as fallbacks when the matching `PZZ_LINK_*` variable is absent. Never used for new configuration. |
| **Image cache** | `<PZZ_LINK_IMAGE_DIR>/<item_id>/<md5(image_url)>.<ext>`, compatible with the existing Faved cache layout. Populated lazily by `/img/:id`. |
| **Raw URL** | A URL read exactly as stored in SQLite. pzz-link does not `urldecode` URL fields (unlike Faved's legacy PHP API). |
| **Bookmark schema** | The existing SQLite tables `items`, `tags`, `items_tags` and `users` (Faved schema). Kept untouched so pzz-link can take over an existing `faved.db`. |
| **Geist family** | The four self-hosted Vercel typefaces: Geist Serif (page and detail titles), Geist Sans (body and UI), Geist Mono (metadata, labels, counts) and Geist Pixel (wordmark only). |
| **UI copy** | Every static string rendered by the viewer, including ARIA labels and placeholders. It is always English; bookmark content stays in whatever language it was saved in. |
| **pzz toolbox** | The project tooling installed by `pzz init`: lat.md, portless, Wish, deepsec, Tear, TLA-ts, glyph-kit, env.style and local agent skills. |
