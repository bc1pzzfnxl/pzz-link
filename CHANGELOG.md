# Changelog

All notable changes to pzz-link are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/); versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]
- **SEO, Open Graph and agent discovery** — both viewers now emit canonical URLs, `noindex, follow` for search/untagged/partial views, Open Graph/Twitter metadata and a generated `public/og-default.png` card (`1200×630`, English title/description); bookmark pages with an image use `/img/:id` as `og:image`. Added `/robots.txt` (`Allow: /` + sitemap), `/sitemap.xml` and `/llms.txt` (site summary, public MCP endpoint and main categories). No RSS feed, no JSON-LD inline, strict CSP unchanged; Cloudflare `VERSION` bumped to `1.4.2` to invalidate cached HTML.
- **Cloudflare Workers deployment** — the `cloudflare/` workspace now lives in the repository: one Worker serves the read-only viewer, public `/mcp` (9 read-only tools) and private `/mcp-private` (18 tools, bearer token, write gate) over D1 and private R2, with Workers Assets from `public/`. Existing Bun/Docker/SQLite deployment remains supported.
- **Server-backed live search on Workers** — when the inline snapshot is off (`INSTANT_UI=off`), `public/app.js` now debounces `/search?q=…&partial=1` requests, updates result rows, count metadata and the URL without a page reload, and cancels stale requests. Clearing the query restores the view search started from (All bookmarks, Untagged or the active category), or All bookmarks when loaded directly on `/search`. Partial search responses include `meta` and `remaining`; SSR/no-JS search stays intact.
- **Deploy-safe viewer cache** — Workers page, sidebar, sidebar HTML and `/tags.css` cache keys include the app `VERSION`; bumping it (now `1.4.1`) invalidates stale cached HTML after a deployment instead of waiting for the old TTL.
- **Add MCP button** — the Workers top bar has a small `Add MCP` button next to `Theme` opening a dialog for the public read-only MCP endpoint (`/mcp`). It opens on a `Setup to agent` tab with a copyable setup prompt, keeps a second `Config` tab with the copyable JSON client configuration, hides when `MCP_PUBLIC_ENABLED=false`, and never exposes the private endpoint or token.

### Added

- **Agent triage guide**: [docs/agent-triage.md](docs/agent-triage.md) documents the Hermes Agent-driven workflow (chat capture, deduplication, metadata/image enrichment, MCP-only writes, multi-stage taxonomy and a zero-dependency offline triage helper), with security boundaries and verification steps. Includes the horizontal Pele-rendered [veille workflow SVG](docs/assets/veille-workflow.svg) and its [Mermaid source](docs/diagrams/veille-workflow.mmd).
- **Instant viewer search and categories**: every keystroke updates search results locally and category/tag links switch lists without a document reload, with URL/history sync, tag-chip navigation, local infinite-scroll pages, gzip text responses and the existing SSR/no-JS routes preserved. Collection data is embedded as inert JSON in `<template id="pzz-data">`; no client framework or runtime dependency was added (devDependency `playwright` is used only by the locked proof `bench/instant-ui/run.sh`). See ADR 0008.
- **Progressive infinite scroll**: bookmark lists load the next 50-row page automatically as the reader approaches the `Load more` control (JSON partial fragments, live status, error retry; the link remains a no-JS fallback and `?page=N` deep links still work).
- **Generated categorical tag colors**: every tag (roots and all subfolders) now has a deterministic OKLCH color dot instead of Faved's seven fixed names (which left 98/103 tags gray). Root hues are evenly spaced around the wheel so fewer categories stay far apart and more categories bring hues closer; child hues subdivide their parent sector and depth adjusts lightness. Colors are served as external `/tags.css` keyed by `data-tag-id` (no inline styles, CSP intact), in light/dark pairs with measured contrast ≥3:1 against viewer surfaces; the stored Faved `tags.color` values and MCP contract stay unchanged.

### Changed

- **Lowercase `pzz-link` branding**: the default `SITE_NAME`, wordmark, page titles, docs and MCP server name (`pzz-link MCP`) now use lowercase `pzz-link`, matching the repository name and the other `pzz-*` projects.
- **Fresh viewer screenshot**: the README screenshot was regenerated with the current UI, lowercase wordmark/footer and taxonomy paths from the 2026-12-25 migration (`Design/Typography`, `Dev/Framework/Backend`, `Dev/Libraries/Backend`, `AI/Agents/Infrastructure`, `SelfHosted/Platform`, ...), and renamed to `docs/assets/screenshot-viewer.png` to bypass cached old images.

### Fixed

- **Responsive bookmark lists**: list headers, bookmark rows and pagination now span the full available width beside the sidebar and align to shared edges (fixing the centered header vs. left-capped list mismatch on desktop). Detail pages keep a readable 760px measure. Narrow viewports get tighter padding, smaller thumbnails and wrapping pagination without horizontal overflow.

## [1.0.0] - 2026-12-24

### Added

- **Public read-only MCP endpoint** (`PZZ_LINK_MCP_PUBLIC_ENABLED`, default `false`; `PZZ_LINK_MCP_PUBLIC_HOST`, `PZZ_LINK_MCP_PUBLIC_PORT` default `8091`). No bearer token; exposes only 9 read data tools (`pzz_link_status`, `list_bookmarks`, `get_bookmark`, `search_bookmarks`, `list_tags`, `get_tag`, `collection_stats`, `find_duplicates`, `export_bookmarks`), uses the `readonly` + `query_only` reader, and never opens a writer. Outbound `fetch_url_metadata` and all write tools stay private.
- **Private MCP master switch** (`PZZ_LINK_MCP_ENABLED`, default `true`) alongside the existing `PZZ_LINK_MCP_PORT=0` disable. The private MCP keeps all 18 tools and always requires `PZZ_LINK_MCP_TOKEN`; writes remain gated by `PZZ_LINK_MCP_ENABLE_WRITE`.
- `PZZ_LINK_MCP_ACCESS=public|private` support in `bun run mcp:verify`.
- `bun run db:init` (`scripts/init-db.ts`) creates an empty Faved-compatible SQLite database (creating parent directories, refusing to overwrite an existing file, verifying schema and integrity) so fresh self-hosters can start without an existing database. The Docker image also includes `scripts/init-db.ts`, so `docker compose run --rm pzz-link bun run db:init` works for new Docker-only installs.
- Project skill [`.agents/skills/pzz-link-setup/SKILL.md`](.agents/skills/pzz-link-setup/SKILL.md) with the complete self-host checklist: mandatory `.env` values, token generation, `SITE_URL` and MCP URLs, reverse proxy/TLS guidance and verification commands.
- Tests for the public read-only tool allowlist, no-token access, query-only database, write-tool rejection, disabled private MCP writer behavior and `db:init`.
- [ADR 0007](docs/adr/0007-public-and-private-mcp.md) recording the split-surface decision.
- Database engine research note [docs/research/sqlite-engines.md](docs/research/sqlite-engines.md): SQLite vs Turso Database/libSQL comparison and local performance baseline (no engine change).
- ORM and Rocicorp audit [docs/research/orm-and-rocicorp-audit.md](docs/research/orm-and-rocicorp-audit.md): Drizzle vs Prisma performance/fit on Bun + SQLite, and review of Rocicorp Zero/Replicache/zero-sqlite3 (no ORM or sync engine added).

### Changed

- Configuration remains environment-only (no admin panel): `.env.example`, `compose.yaml`, README, SECURITY, CONTRIBUTING, glossary, `lat.md` and the project agent skill document both MCP surfaces and their switches.

## [0.2.1] - 2026-12-24

### Fixed

- **Concurrent bookmark writes**: `add_bookmark` re-checks dedupe inside the insert transaction after metadata fetching (no duplicate rows for one URL), and `update_bookmark` re-reads the item inside the transaction so concurrent partial updates do not lose fields.
- **Back-link open redirect**: the `from` parameter is resolved with `new URL()` against the request origin and rejected unless same-origin, blocking `/\evil.example` and scheme-relative/external links.
- **Read-only deployments**: the SQLite writer and WAL mode are opened only when the MCP server is enabled and `PZZ_LINK_MCP_ENABLE_WRITE=true`; otherwise the MCP server also uses the read-only `query_only` connection. The viewer always opens SQLite `readonly` + `query_only`.
- **Transactions and snapshots**: `withTransaction` rejects async/thenable callbacks, and `loadCollection` reads items/tags/links from one read-transaction snapshot.
- **Image cache writes** use a `randomUUID()` temp filename before atomic rename.

### Added

- Tear model test, TLA-ts interleaving model and property-based URL-normalisation test in `tests/`.
- Connection-mode tests in `tests/server.test.ts` and regression tests for concurrent bookmark writes, async transaction callbacks and `from` sanitising.
- [ADR 0006](docs/adr/0006-audit-hardening.md) recording the audit fixes.

## [0.2.0] - 2026-12-24

### Changed

- **pzz-link identity everywhere**: default `SITE_NAME` is now `pzz-link`; header, page titles, sidebar footer, docs and screenshot use pzz-link. The MCP server advertises **`pzz-link MCP`** and the status tool is renamed `pzz_link_status` (data fields unchanged).
- Environment variables are now `PZZ_LINK_*` (`PZZ_LINK_DB_PATH`, `PZZ_LINK_IMAGE_DIR`, `PZZ_LINK_MCP_*`, `PZZ_LINK_IMAGE_MAX_BYTES`, `PZZ_LINK_PAGE_MAX_BYTES`); legacy `FAVED_*` names remain read-only fallbacks. `Dockerfile`, `compose.yaml`, `.env.example`, README and the deployment stack use the new names.
- Markdown exports start with `# pzz-link export`. Internal error/schema helper names were renamed (`PzzLinkError`, `assertBookmarkSchema`, `pzzLinkStatus`).

### Added

- **List thumbnails**: list rows with an image show an 88×56 px (64×48 px mobile) thumbnail linking to the detail page; rows without an image stay full-width.
- **Image placeholders and cache busting**: failed list/detail images show an inline SVG placeholder (dashed frame + "Preview unavailable" on detail); every `/img/:id` URL is versioned with `?v=<updated_at || created_at>` so MCP updates bypass the 24 h browser cache. Detail previews use a stable 16:9 box.
- **BMP and TIFF** image support in the magic-byte detector and proxy, matching the inherited image rules (SVG stays rejected).
- `tests/config.test.ts` for env precedence/legacy aliases; tests for thumbnails, versioned image URLs, placeholder markup and BMP/TIFF detection.
- [ADR 0005](docs/adr/0005-pzz-link-identity-and-images.md) recording the identity, thumbnail and freshness decisions.

## [0.1.1] - 2026-12-24

### Changed

- Replaced Departure Mono with the Geist family (SIL OFL 1.1, from the `geist` npm package): Geist Serif for page/detail titles, Geist Sans for body and UI, Geist Mono for metadata/labels/counts, Geist Pixel for the wordmark only. See ADR 0004.
- Increased body copy and search input text to 16px, capped reading measures at 65ch, added tabular figures for dates/counts and removed global `font-synthesis: none`.
- Translated all viewer copy, ARIA labels, placeholders, empty states and page titles to English (`<html lang="en">`); `rg` the UI if in doubt: no French copy remains.
- Updated `AGENTS.md` project notes, ADRs, glossary, README and tests to match the new typography and English-copy rule.

## [0.1.0] - 2026-12-24

### Added

- Initial open-source release.
- Read-only Bun + Hono server-rendered viewer over an existing Faved SQLite database.
  - Persistent collapsible tag sidebar, pinned roots first, distinct subtree counts, mobile drawer.
  - Compact bookmark list, tag pages, search, pagination and detail page.
  - Light/dark theme with blog-compatible palette, self-hosted Departure Mono font.
  - Lazy image proxy/cache compatible with Faved's `img/<item_id>/<md5(url)>.<ext>` layout.
- Integrated MCP server (Streamable HTTP, SSE, stateful sessions, bearer auth) with 18 tools kept compatible with `faved-mcp` v0.1.2.
- Transactions for writes, WAL mode, dry-run destructive tools, write gate, local-path gate.
- SSRF-guarded metadata and image fetching with size, timeout and magic-byte checks.
- HTML / Pocket ZIP / canonical JSON imports and JSON / CSV / Markdown exports.
- Dockerfile, example compose stack, CI workflow, tests, lat.md knowledge graph, ADRs, glossary and local agent skills from the pzz toolbox.
