# ADR 0005 — pzz-link identity, list thumbnails and image freshness

- Status: accepted
- Date: 2026-12-24

## Context

After the first production cutover (0.1.x), pzz-link still displayed the old Faved name in headers, page titles, defaults and parts of the MCP surface. The bookmark list also had no thumbnails: images appeared only on the detail page, although existing bookmark image URLs and cache files could already be present. Faved showed a thumbnail in every list/card row and a larger preview in detail; pzz-link needed the same presentation with its own identity.

## Decision

### Identity

- User-facing name: **pzz-link** (`SITE_NAME` default), wordmark in Geist Pixel with a "bookmarks" subline; every page title, footer and meta string uses it.
- MCP server name: **pzz-link MCP** (`initialize` serverInfo), instructions written for pzz-link, status tool **`pzz_link_status`** (data fields unchanged).
- Configuration: `PZZ_LINK_*` variables (`PZZ_LINK_DB_PATH`, `PZZ_LINK_IMAGE_DIR`, `PZZ_LINK_MCP_*`, limits, etc.), documented in `.env.example`, compose, Dockerfile and README. Legacy `FAVED_*` names remain read-only fallbacks (`src/config.ts`) so a cutover deployment keeps running during the rename; `PZZ_LINK_*` always wins. `MCP_HOST` / `MCP_PORT` remain accepted aliases.
- Internal class/function names tied to the old brand are renamed (`PzzLinkError`, `assertBookmarkSchema`, `pzzLinkStatus`). "Faved" remains only where it describes the inherited database schema (`faved.db`) and migration history. Infrastructure hostnames and the database filename are unchanged in this patch; they are deployment coordinates, not UI branding.

### Images

- **List thumbnails:** each list row with a non-empty `image` shows an 88×56 px (64×48 px on mobile) `object-fit: cover` thumbnail in a soft panel, linking to the bookmark detail. Rows without an image stay full-width (no placeholder box); the complete list stays lightweight.
- **Placeholders:** a failed image load adds `is-broken` to its frame via the external `app.js` (CSP-safe) and reveals a dashed panel with a small image SVG instead of leaving a broken icon or collapsing the row. The detail page uses the same mechanism with a 16:9 box and "Preview unavailable".
- **Cache busting:** every `/img/:id` URL carries `?v=<updated_at || created_at>`; MCP updates bump `updated_at`, so browsers stop showing a stale image even though responses keep `Cache-Control: public, max-age=86400`. Detail images are sized by a 16:9 container with fixed intrinsic dimensions to avoid layout shift.
- **Formats:** the magic-byte detector now also accepts BMP (`BM`) and TIFF (`II*\0` / `MM\0*`), matching the old PHP image layer; SVG stays rejected for XSS safety. Size limits remain 8 MB per image / 2 MB per HTML page by default.
- **Cache reuse:** the server keeps reading `<imageDir>/<item_id>/<md5(raw image URL)>.<ext>`. Cached files with a non-matching key are ignored and fetched on demand; missing raster images show the placeholder when the remote source fails.
- List items are built as `ListItem = CompactItem & { image }` in the web layer so MCP `list_bookmarks` output does not gain an extra field.

## Consequences

- The home page now renders thumbnails (`<img>` per image-bearing row), while search/tag/list HTML stays server-rendered and small; rows without image URLs remain text-only.
- Browsers may cache `/img/:id?v=...` for 24 hours safely; an update changes the URL. Old cache files under previous keys are left in place (same practical behaviour as the old stack) and can be pruned manually.
- Existing clients referencing `faved_status` must use `pzz_link_status`; a server key rename from `faved` to `pzz_link` is a client config change.
- Tests cover thumbnails, detail fallback markup, versioned image URLs, BMP/TIFF/BMP magic detection, pzz-link titles and env precedence/legacy aliases. ADR 0004 remains the typography source of truth (wordmark is pzz-link).
