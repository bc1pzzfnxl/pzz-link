# Security policy

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's private vulnerability reporting ("Report a vulnerability" in the Security tab) or contact the maintainer listed in `package.json` / `LICENSE` directly. Include a description, reproduction steps and affected version. You can expect an acknowledgement within a few days.

## Threat model and design choices

pzz-link has three HTTP surfaces with very different trust levels:

| Surface | Exposure | Protection |
|---|---|---|
| Viewer (`UI_PORT`, default 8080) | Intended to be public | Strictly read-only: no mutation routes (405), SQLite opened `readonly` + `query_only`, HTML auto-escaped, CSP `default-src 'self'`, no inline scripts/handlers, image proxy only serves validated raster types (PNG, JPEG, GIF, WebP, AVIF, BMP, TIFF) with bounded size and time. |
| Private pzz-link MCP (`PZZ_LINK_MCP_ENABLED`, port `PZZ_LINK_MCP_PORT`, default 8090) | Private/internal preferred; terminate TLS in a reverse proxy if exposed | Server name `pzz-link MCP`. Bearer token compared in constant time (`PZZ_LINK_MCP_TOKEN`, required). All 18 tools, including `fetch_url_metadata` and writes; write tools require `PZZ_LINK_MCP_ENABLE_WRITE=true`, otherwise the server uses a `query_only` database connection. Destructive tools default to `dry_run=true`. |
| Public pzz-link MCP (`PZZ_LINK_MCP_PUBLIC_ENABLED`, default off; port `PZZ_LINK_MCP_PUBLIC_PORT`, default 8091) | Public by design when explicitly enabled | No bearer token by design. Only 9 read data tools (no write tools, no `fetch_url_metadata`), `readonly` + `query_only` SQLite connection, never opens a writer. Disabled by default: unless explicitly enabled, no listener is opened. Apply reverse-proxy rate limits when exposing it publicly. |

- **Never commit** `.env`, tokens, real bookmark databases, image caches or exports. The inherited database may still store legacy password hashes in `users` (pzz-link does not use them); if such a database leaks, rotate those accounts if you ever restore the old application.
- **The viewer and optional public MCP are public by design.** The public MCP is disabled by default (`PZZ_LINK_MCP_PUBLIC_ENABLED=false`); when enabled it has no authentication but cannot write or trigger outbound fetches. If you need privacy for the viewer, put an access proxy / basic auth in front of it; pzz-link itself has no login.
- **Private MCP token.** Required whenever the private MCP is enabled. Use a long random value (`openssl rand -hex 32`). Rotate it if in doubt and update clients. The server never logs it. The public MCP intentionally requires no token.
- **Local paths.** `import_bookmarks` (private MCP only) refuses `path` inputs unless `PZZ_LINK_MCP_ALLOW_LOCAL_PATHS=true`. Leave it false for remote agents; prefer `content_base64`. Legacy `FAVED_*` variable names are only read as fallbacks when the matching `PZZ_LINK_*` name is absent.
- **ZIP imports** are bounded (entry size, total expanded size) and parsed in memory. Image downloads are bounded by `PZZ_LINK_IMAGE_MAX_BYTES` and accepted only when magic bytes match PNG, JPEG, GIF, WebP, AVIF, BMP or TIFF; SVG and HTML are rejected because SVG can carry script. HTML metadata pages are bounded by `PZZ_LINK_PAGE_MAX_BYTES`.
- **Image loading.** List thumbnails and detail previews load images only from same-origin `/img/:id` (CSP `img-src 'self' data:`); failed loads show an inline text/SVG placeholder, never remote HTML. Image URLs include an `updated_at` cache-busting query so updated images are not hidden by browser caching.
- **SSRF guard.** Every outbound request (metadata pages and images) validates the scheme (`http`/`https`), resolves the hostname and rejects private, loopback, link-local, CGNAT, multicast, documentation and other non-public ranges (including IPv4-mapped IPv6). Redirects are followed manually and are re-validated on every hop (max 5). **Residual risk:** the fetch itself may re-resolve the hostname, so a DNS-rebinding attacker controlling a hostname could pass validation and then resolve to an internal address. This is documented and accepted for a personal bookmark tool; do not run pzz-link in a network where an untrusted user can supply arbitrary URLs and reach sensitive internal services without an egress firewall.
- **Deleted bookmarks/images.** Deletes remove database rows and the item's cached image directory; they do not touch backup files you keep elsewhere.
- **Rollback.** A write-enabled private pzz-link MCP deployment enables SQLite WAL mode (the writer is opened only when the private MCP is enabled and `PZZ_LINK_MCP_ENABLE_WRITE=true`; the viewer and public MCP never open one). The old Faved PHP stack can still open the database after a rollback; stop pzz-link before restoring an older backup file.

## Supported versions

Only the latest minor release (currently `1.0.x`) receives security fixes.
