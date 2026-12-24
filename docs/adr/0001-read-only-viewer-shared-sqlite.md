# ADR 0001 — Read-only viewer sharing the Faved SQLite database

- Status: accepted (amended by [ADR 0006](0006-audit-hardening.md) for conditional writer/WAL and [ADR 0007](0007-public-and-private-mcp.md) for the private/public MCP split)
- Date: 2026-12-24

## Context

The previous setup ran Faved (PHP 8.5 + Apache), patched read-only, with a separate Python `faved-mcp` process inside the same container. Both were far heavier than needed for the actual use: a small bookmark collection read from a phone or laptop, and written only by agents through MCP. The SQLite database and image cache already existed and should be kept.

## Decision

- Replace the PHP/Apache app with one Bun process serving:
  - a public, strictly read-only SSR viewer (`src/web/`), and
  - the MCP server over Streamable HTTP (`src/mcp/`).
- Keep the Faved SQLite schema untouched (`items`, `tags`, `items_tags`, `users`) and open the same `faved.db` in place. No migration layer.
- Open two SQLite connections in the same process: a `query_only` reader for the viewer, and a read/write connection for MCP writes. Enable WAL at startup so reads do not block while an agent writes.
- The viewer has no mutation routes; every non-GET method returns `405`. All writes live in `src/domain/` and are reachable only through MCP tools, gated by `PZZ_LINK_MCP_ENABLE_WRITE` (initially named `FAVED_MCP_ENABLE_WRITE`).
- MCP tools talk directly to SQLite in transactions instead of going through Faved's PHP REST API. There is no intermediate HTTP API.
- Preserve Faved's image cache layout (`<imageDir>/<item_id>/<md5(image_url)>.<ext>`) so existing cached images are served as-is and new ones are written in the same place.
- Read URLs and image URLs raw from SQLite rather than reproducing Faved's PHP `urldecode()` quirk (which turns `%20` and `+` into spaces in URL fields). Normalisation for comparison stays separate (`src/domain/url.ts`).

## Consequences

- The viewer and MCP are tiny and fast on a Raspberry Pi; no PHP runtime, Apache, Composer or Python venv.
- Rollback to the old Faved container remains possible: the schema is intact and WAL is understood by SQLite/PHP. Stop pzz-link before restoring a backup.
- The old container must not run against the same database simultaneously once pzz-link writes (single-writer expectations, image cache writes). Cutover is a container replacement, not a side-by-side long-term deployment.
- Importing Faved's PHP logic was only needed for the tool/domain semantics (tags, imports, metadata extraction); no Faved PHP code is vendored.
