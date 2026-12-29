# pzz-link

**pzz-link** is a very light, **read-only bookmark viewer** with an **integrated pzz-link MCP server**, built over an existing bookmark SQLite database (the Faved schema). It can expose two MCP surfaces: a **private read/write** endpoint with a bearer token and an optional **public read-only** endpoint without a token. Additions and edits go through the private MCP; the website itself never writes to the collection.

Built with Bun, Hono and SQLite — no client framework, no build step. All interface copy is in English. Typography uses the [Geist](https://vercel.com/font) family over a monochrome light/dark palette: Geist Serif titles, Geist Sans body text, Geist Mono metadata and a Geist Pixel wordmark.

## How links get in

The viewer has no write controls or mutation routes. You send links to an agent connected to the private MCP; the agent calls tools such as `add_bookmark`, `update_bookmark` and `tag_bookmarks`, and the viewer reflects the result from SQLite. The optional public MCP is read-only as well.

### How a link reaches the viewer

You send links to an agent; it writes through the private MCP. The website only reads SQLite.

```text
┌────────────────────┐     ┌─────────────────────┐     ┌─────────────────┐
│ Send link to agent │ ──► │ Agent → private MCP │ ──► │ Viewer shows it │
└────────────────────┘     └─────────────────────┘     └─────────────────┘
```

*How a link reaches the viewer. Send link to agent, then Agent → private MCP, then Viewer shows it*

Source: pzz-link architecture (ADR 0001, ADR 0007)

See [docs/agent-triage.md](docs/agent-triage.md) for the full agent workflow: system prompt, triage skill, offline helper, multi-stage taxonomy and safety rules. Horizontal workflow diagram: [docs/assets/veille-workflow.svg](docs/assets/veille-workflow.svg) (source: [docs/diagrams/veille-workflow.mmd](docs/diagrams/veille-workflow.mmd), rendered with Pele).

![pzz-link bookmark viewer](docs/assets/screenshot-viewer.png)

## Features

- **View-only web app** — server-rendered HTML, compact full-width list with bookmark thumbnails, detail pages, search and progressive infinite scroll (`Load more` fallback without JS). Search updates live on every keystroke: the Bun viewer uses an inert collection snapshot, while the Cloudflare Workers deployment falls back to debounced `/search?q=…&partial=1` requests when the snapshot is disabled. Either way URLs/history match the SSR pages. No mutation endpoints exist; every non-GET method answers `405`.
- **Bookmark thumbnails** — the list shows each bookmark's image (up to 88×56 px) with a dashed placeholder when a fetch fails; detail pages show a 16:9 preview. Image URLs are versioned by `updated_at` so updates through MCP appear immediately instead of waiting out the browser cache.
- **Always-on category sidebar** — full tag tree with collapsible folders (`<details>`), generated categorical color dots (OKLCH root hues evenly spaced around the wheel, subfolder variants in their parent sector, measured 3:1+ light/dark contrast via `/tags.css`), pinned roots first, distinct bookmark counts per subtree, remembered open/closed state, mobile drawer. In the Workers deployment a small `Add MCP` button opens a dialog with the copyable public read-only MCP configuration (never the private token).
- **Readable type system** — Geist Serif display titles, Geist Sans body at 16px with capped measures, Geist Mono for dates, domains, counts and labels, Geist Pixel only for the wordmark; all four variable fonts self-hosted as woff2.
- **Scrape-friendly discovery** — every page has canonical URLs, Open Graph/Twitter cards and a generated `1200×630` default card (`/og-default.png`); bookmark pages with an image reuse `/img/:id`. `/robots.txt` allows crawling and points to `/sitemap.xml`; `/llms.txt` gives agents a short site/MCP overview. No RSS feed (the public MCP is the feed), strict CSP unchanged.
- **pzz-link MCP, two surfaces** — Streamable HTTP with stateful sessions and SSE responses. The **private** endpoint exposes all 18 tools, requires `PZZ_LINK_MCP_TOKEN`, and gates writes behind `PZZ_LINK_MCP_ENABLE_WRITE`; it is compatible with the historical `faved-mcp` client contract (same input schemas, `{ok, data}` envelope and most tool names; the status tool is `pzz_link_status`). The optional **public** endpoint requires no token, exposes 9 read-only data tools, uses a `query_only` SQLite connection, and never exposes write tools or `fetch_url_metadata`. Writes go straight to SQLite in transactions.
- **Keeps your library** — opens an existing `faved.db` in place and reuses the `img/<item_id>/<md5(url)>.<ext>` image cache. No migration, no export/import step.
- **Image proxy** — images are served from the local cache, fetched lazily through an SSRF-guarded client when missing, size-limited, type-checked from magic bytes (PNG, JPEG, GIF, WebP, AVIF, BMP, TIFF; SVG rejected) and cached for the next visit.
- **Safe by default** — the public MCP endpoint is disabled until `PZZ_LINK_MCP_PUBLIC_ENABLED=true`; the private MCP requires a bearer token and writes are disabled until `PZZ_LINK_MCP_ENABLE_WRITE=true`; destructive tools default to `dry_run=true`; local import paths are disabled unless explicitly allowed; metadata and image fetches reject private/loopback/link-local addresses.
- **Open-source ready** — MIT licence, ADRs, glossary, CI, tests, local agent skill, Dockerfile and compose example.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    U[Public visitor]
  end
  subgraph Agents
    A[Private MCP client / agent]
    P[Public MCP client]
  end
  subgraph pzz-link["pzz-link (one Bun process)"]
    W[Viewer :8080<br/>SSR, GET only]
    M[Private MCP :8090<br/>Bearer token, 18 tools]
    MU[Public MCP :8091<br/>No token, 9 read tools]
    R[(SQLite reader<br/>query_only)]
    W --> R
    MU --> R
    M --> R
    M --> DB[(faved.db<br/>WAL, transactions)]
  end
  U --> W
  A -->|/mcp| M
  P -->|/mcp| MU
  W -.->|lazy cache write| IMG[img cache directory]
  M -.->|metadata / image fetch<br/>SSRF-guarded| NET[(public web)]
```

- **One process, up to three HTTP listeners.** The viewer (`UI_PORT`), the private MCP (`PZZ_LINK_MCP_PORT`), and the optional public read-only MCP (`PZZ_LINK_MCP_PUBLIC_PORT`) are independent listeners in the same codebase. Disable them with `UI_PORT=0`, `PZZ_LINK_MCP_ENABLED=false` / `PZZ_LINK_MCP_PORT=0`, and `PZZ_LINK_MCP_PUBLIC_ENABLED=false` (the default). The public MCP listener requires explicit opt-in; without it, no public MCP port is opened.
- **One database, two connections when writing.** The viewer and the public MCP always use a `readonly` + `query_only` SQLite connection. Only the private MCP can get a read/write connection (with WAL enabled), and only when `PZZ_LINK_MCP_ENABLED=true`, `PZZ_LINK_MCP_PORT > 0`, and `PZZ_LINK_MCP_ENABLE_WRITE=true`; otherwise no writer is opened and the private MCP reads through the shared reader.
- **No API layer between MCP and SQLite.** Domain modules (`src/domain/`) own every read and write; the MCP server (`src/mcp/`) only validates inputs and wraps results. The web app (`src/web/`) imports the read helpers only.

More detail: [ADR 0001](docs/adr/0001-read-only-viewer-shared-sqlite.md), [0002](docs/adr/0002-mcp-contract-parity.md), [0003](docs/adr/0003-web-ssr-minimal-ui.md), [0004](docs/adr/0004-geist-typography.md), [0005](docs/adr/0005-pzz-link-identity-and-images.md), [0006](docs/adr/0006-audit-hardening.md), [0007](docs/adr/0007-public-and-private-mcp.md), [0008](docs/adr/0008-client-side-instant-ui.md), [0009](docs/adr/0009-categorical-tag-colors.md), [0010](docs/adr/0010-seo-open-graph-discovery.md), and [lat.md/lat.md](lat.md/lat.md).

## Quick start

Requirements: [Bun](https://bun.sh) 1.4 or newer (1.5 recommended), and an existing bookmark data directory containing `faved.db` (and usually `img/`).

```bash
bun install
cp .env.example .env
# edit .env: PZZ_LINK_DB_PATH, PZZ_LINK_IMAGE_DIR, SITE_URL, PZZ_LINK_MCP_TOKEN...
# Optional: create an empty Faved-compatible database if you do not have one:
bun run db:init
PZZ_LINK_MCP_ENABLE_WRITE=true bun run start
```

- Viewer: <http://127.0.0.1:8080> (public, read-only) — set `SITE_URL` to your public HTTPS origin when behind a reverse proxy.
- Private pzz-link MCP endpoint: `http://127.0.0.1:8090/mcp` with `Authorization: Bearer <PZZ_LINK_MCP_TOKEN>`
- Optional public read-only MCP (after setting `PZZ_LINK_MCP_PUBLIC_ENABLED=true`): `http://127.0.0.1:8091/mcp` (no token)

For a complete first-run checklist (env values, generated token, URLs, reverse proxy and verification), follow the project skill [`.agents/skills/pzz-link-setup/SKILL.md`](.agents/skills/pzz-link-setup/SKILL.md), or ask a coding agent to use the `pzz-link-setup` skill.

For local development with a named URL and watch mode:

```bash
bun run dev:portless
```

`bun run dev` runs `bun --watch src/server.ts`. The project is initialised with the [pzz](https://github.com/bc1pzzfnxl/pzz) toolbox (`portless`, `lat.md`, `env.style`, Tear, TLA-ts, glyph-kit, Wish, deepsec and project-local skills under `.agents/skills/`).

## Docker

A multi-stage `Dockerfile` and an example `compose.yaml` are included. The image runs as the unprivileged `bun` user (uid 1000), listens on `8080` (viewer), `8090` (private MCP), and optionally `8091` (public read-only MCP), and displays `pzz-link` by default.

```bash
docker compose up -d --build
```

Mount your bookmark data directory at `/data` (`faved.db` + `img/`) and make it writable by uid 1000:

```bash
chown -R 1000:1000 /path/to/data
# Optional for a brand-new empty library (the image includes db:init):
docker compose run --rm pzz-link bun run db:init
```

Publish the viewer port publicly (through your reverse proxy for TLS). For the **private** MCP, keep `8090` on an internal Docker network and proxy a dedicated TLS hostname to `pzz-link:8090/mcp`; the server enforces the bearer token, but TLS terminates at the proxy. To expose the optional **public** read-only MCP, set `PZZ_LINK_MCP_PUBLIC_ENABLED=true` and proxy a separate hostname to `pzz-link:8091/mcp` (no token is required by design; it has no write tools and no outbound fetch tool). To let an existing reverse proxy container reach these ports, attach both containers to a shared Docker network.

## Cloudflare Workers deployment

The repository also contains the production Cloudflare Workers deployment under [`cloudflare/`](cloudflare/): one Worker (`pzz-link`) serves the read-only viewer, the public read-only MCP at `/mcp` (9 tools, no token) and the private MCP at `/mcp-private` (18 tools, bearer secret, write gate) over D1 and a private R2 bucket. Static viewer assets come from `public/` via Workers Assets.

- `cloudflare/src/index.ts` routes `/healthz`, `/mcp*` and the viewer.
- `cloudflare/web/` contains the D1-backed SSR viewer, edge cache, R2 image service and server-backed live search fallback (`/search?q=…&partial=1`) used when the optional inline snapshot is off.
- `cloudflare/mcp/` contains the stateless Streamable HTTP MCP handler and D1 tool implementations.
- `cloudflare/docs/` documents the D1 schema/migrations, MCP contract, web/R2 design and CI/DNS setup; `cloudflare/cloudflare.config.ts` declares the production bindings and custom domain `pzz-link.bc1pzzfnxl.com`.
- Production uses Cloudflare Workers Builds connected to `main` for `cloudflare/**` and `public/**`: pushes run `./node_modules/.bin/cf deploy --no-provision` automatically, and pull requests can use `./node_modules/.bin/cf previews deploy` against the preview D1/R2 bindings.

```bash
cd cloudflare
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run build
```

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PZZ_LINK_DB_PATH` | `./data/faved.db` | Existing bookmark SQLite database (Faved schema). |
| `PZZ_LINK_IMAGE_DIR` | `<dirname(PZZ_LINK_DB_PATH)>/img` | Image cache directory (`<dir>/<item_id>/<md5(image_url)>.<ext>`). |
| `UI_HOST` | `127.0.0.1` | Viewer bind address (`0.0.0.0` in the Docker image). |
| `UI_PORT` | `8080` | Viewer port. Set `0` to disable the viewer. |
| `SITE_NAME` | `pzz-link` | Name shown in the header, sidebar footer and page titles. |
| `SITE_URL` | `http://localhost:<UI_PORT>` | Public URL reported by the `pzz_link_status` tool. |
| `PZZ_LINK_MCP_ENABLED` | `true` | Master switch for the private MCP listener. Set `false` to disable it (and its writer). |
| `PZZ_LINK_MCP_HOST` | `127.0.0.1` | Private MCP bind address (`0.0.0.0` in the Docker image). |
| `PZZ_LINK_MCP_PORT` | `8090` | Private MCP port. Set `0` to disable the listener. |
| `PZZ_LINK_MCP_TOKEN` | _(empty)_ | **Required when the private MCP is enabled.** Bearer token for private `/mcp`. |
| `PZZ_LINK_MCP_ENABLE_WRITE` | `false` | Enables add/update/delete/import tools on the private MCP. When false they answer `{ok:false, code:"write_disabled"}`. |
| `PZZ_LINK_MCP_PUBLIC_ENABLED` | `false` | Enables the optional public read-only MCP listener (no token, read-only tools only). |
| `PZZ_LINK_MCP_PUBLIC_HOST` | `127.0.0.1` | Public MCP bind address (`0.0.0.0` in the Docker image). |
| `PZZ_LINK_MCP_PUBLIC_PORT` | `8091` | Public MCP port (must differ from `PZZ_LINK_MCP_PORT` when both are enabled). |
| `PZZ_LINK_MCP_ALLOW_LOCAL_PATHS` | `false` | Allows `import_bookmarks` to read a server-side `path` (otherwise only `content_base64`). |
| `PZZ_LINK_MCP_TIMEOUT` | `15` | Outbound metadata/image fetch timeout in seconds (1–120). |
| `PZZ_LINK_IMAGE_MAX_BYTES` | `8388608` | Maximum remote image size. |
| `PZZ_LINK_PAGE_MAX_BYTES` | `2097152` | Maximum fetched HTML page size for metadata. |
| `PUBLIC_DIR` | `./public` | Static assets directory (CSS, JS, fonts, favicon). |

Legacy `FAVED_*` names (and `MCP_HOST` / `MCP_PORT`) are still read as fallbacks for deployments migrating from the old stack; `PZZ_LINK_*` always wins. See [ADR 0005](docs/adr/0005-pzz-link-identity-and-images.md).

## pzz-link MCP

pzz-link exposes two independent MCP surfaces in the same process:

- **Private MCP (read/write)** — `PZZ_LINK_MCP_ENABLED=true` (default) and `PZZ_LINK_MCP_PORT=8090`; bearer token required (`PZZ_LINK_MCP_TOKEN`); all 18 tools; write tools additionally require `PZZ_LINK_MCP_ENABLE_WRITE=true`. Health service: `pzz-link-mcp`.
- **Public MCP (read-only)** — `PZZ_LINK_MCP_PUBLIC_ENABLED=true` and `PZZ_LINK_MCP_PUBLIC_PORT=8091`; **no bearer token**; only the 9 read data tools marked `yes` in the Public column below; uses the `readonly` + `query_only` SQLite connection. It never exposes write tools or `fetch_url_metadata` and never opens a writer. Health service: `pzz-link-mcp-public`. Disabled by default.

Both use:

- Server name: `pzz-link MCP`, advertised in the MCP `initialize` response.
- Transport: **Streamable HTTP** (stateful sessions via `Mcp-Session-Id`, SSE responses or JSON negotiation handled by the official TypeScript SDK).
- Tools return `structuredContent` and a JSON `content[0].text` with `{ok:true, data:...}` on success and `{ok:false, code, message, details?}` on domain errors. On the public endpoint `pzz_link_status` reports `write_enabled:false` and `role:"reader"` even if the process has writes enabled for the private endpoint.

### Tools

| Tool | Public | Private write gate | Purpose |
|---|---|---|---|
| `pzz_link_status` | yes | no | Service version, mode, item/tag counts, latency. |
| `list_bookmarks` | yes | no | Filter by tag (subtree), domain, text, dates, image, untagged; sort and paginate. |
| `get_bookmark` | yes | no | One bookmark by id or normalized URL, full metadata and tag paths. |
| `search_bookmarks` | yes | no | Rank title > description > URL matches, with optional tag/domain filters. |
| `list_tags` | yes | no | Tag tree or flat list, optional direct and subtree counts. |
| `get_tag` | yes | no | One tag by id/path: ancestors, children, optional bookmarks. |
| `collection_stats` | yes | no | Totals, folders, top domains, untagged, duplicates. |
| `find_duplicates` | yes | no | Duplicate groups by normalized URL, optional title-similarity pass. |
| `fetch_url_metadata` | no | no | Preview title/description/image of a URL without saving it (SSRF-guarded); private only. |
| `add_bookmark` | no | **yes** | Add with metadata fetch, tag resolution and dedupe policy (`error`/`return_existing`/`allow`). |
| `update_bookmark` | no | **yes** | Update fields and optionally replace tags; optional metadata refetch. |
| `delete_bookmarks` | no | **yes** | Delete by ids; `dry_run=true` by default. |
| `tag_bookmarks` | no | **yes** | Add, remove or replace tags on several bookmarks (exactly one mode). |
| `create_tag` | no | **yes** | Create a tag/folder (slashes create ancestors). |
| `update_tag` | no | **yes** | Rename, describe, recolor, pin or move a tag and its subtree. |
| `delete_tag` | no | **yes** | Delete a tag subtree; `detach` keeps bookmarks, `delete_items` removes them; dry run by default. |
| `import_bookmarks` | no | **yes** | Import HTML (Netscape), Pocket ZIP or canonical JSON via base64 (or local path when allowed). |
| `export_bookmarks` | yes | no | Export JSON, CSV or Markdown, optionally scoped to a tag. |

### Client examples

Private endpoint (bearer token):

```yaml
mcp_servers:
  pzz_link:
    url: https://mcp-private.example.com/mcp
    headers:
      Authorization: Bearer ${PZZ_LINK_MCP_TOKEN}
    enabled: true
```

Public read-only endpoint (no token):

```yaml
mcp_servers:
  pzz_link_public:
    url: https://mcp-public.example.com/mcp
    enabled: true
```

A raw JSON-RPC flow with `curl` (initialize → session header → tools/call) works against `/mcp`; see the project skill `.agents/skills/pzz-link/SKILL.md` for an agent-oriented workflow.

## Database compatibility (Faved schema)

pzz-link keeps the bookmark schema untouched (`items`, `tags`, `items_tags`, `users`). SQLite WAL mode is enabled only when the write-enabled MCP server opens its read/write connection; a viewer-only or write-disabled deployment opens no writer. This lets it take over an existing Faved data directory without a migration.

- **Item order** is `id DESC` (newest first), matching the legacy API and MCP behaviour.
- **URLs and image URLs are read as stored** from SQLite. The legacy PHP API ran `urldecode()` on both fields, which turned `%20` and `+` into spaces in query strings; pzz-link keeps the raw values so outbound links and image fetches stay correct. URL dedupe/search uses normalized URLs (tracking params, fragments, trailing slash, default ports and sorted query parameters removed).
- **Image cache** uses the existing `<imageDir>/<item_id>/<md5(image_url)>.<ext>` layout. Cached raster images are served immediately; missing ones are fetched on view through the SSRF guard and cached in the same layout. SVG is rejected (stored-XSS prevention).
- **`list_tags` subtree counts** add direct counts per tag, like the legacy MCP (a bookmark filed under two sub-tags counts twice in the parent's count). The web sidebar uses distinct bookmark counts per subtree so its numbers match filtered pages.
- **Write capability** comes from `PZZ_LINK_MCP_ENABLE_WRITE` only; legacy user accounts and roles are not used. `users` rows are left untouched for rollback.
- **Imports** apply the same folder/tag semantics as Faved's bookmark and Pocket importers and return `{imported, skipped, tags}` for every format.
- Other deliberate differences are listed in [ADR 0002](docs/adr/0002-mcp-contract-parity.md).
- Database engine evaluation (SQLite vs Turso Database/libSQL and local performance baseline): [`docs/research/sqlite-engines.md`](docs/research/sqlite-engines.md). ORM and Rocicorp audit (Drizzle, Prisma, Zero, Replicache, zero-sqlite3): [`docs/research/orm-and-rocicorp-audit.md`](docs/research/orm-and-rocicorp-audit.md).
- **Instant viewer interactions** (live per-keystroke search, local category switching, URL/history sync, no-JS fallback) are recorded in [ADR 0008](docs/adr/0008-client-side-instant-ui.md); the locked proof is `sh bench/instant-ui/run.sh`.

## Development

```bash
bun install
bun run typecheck     # tsrs --noEmit (same diagnostics as tsc)
bun run lint          # biome check .
bun run test          # bun test (unit + HTTP MCP + web, no network)
bun run lat:check     # validate lat.md knowledge graph
bun run mcp:verify    # read-only smoke check against a running pzz-link MCP endpoint
bun run fonts:sync    # re-copy Geist woff2 files from node_modules/geist
bun run check         # typecheck + lint + test + lat:check
```

`bun run db:init` creates an empty Faved-compatible database (without overwriting an existing one). `bun run mcp:verify` reads `PZZ_LINK_MCP_ACCESS` (`private` by default, or `public`), `PZZ_LINK_MCP_URL` (default `http://127.0.0.1:8090/mcp` for private, `8091` for public) and, for private only, `PZZ_LINK_MCP_TOKEN`. It verifies the expected tool allowlist and never writes.

Tests use temporary bookmark databases (real schema) and never touch a production database or the network: SSRF checks are verified on loopback/literal addresses, image serving uses a pre-populated cache file, and image type detection covers all accepted formats. Additional model checks live in `tests/domain.property.test.ts` (property-based), `tests/mcp-db.tear.ts` (Tear model test) and `tests/add-bookmark.tla.ts` (TLA-ts interleaving model).

Project layout:

```
src/
  server.ts              entry point, opens DBs, starts viewer and enabled MCP listeners
  config.ts              environment parsing (PZZ_LINK_* plus legacy fallbacks)
  domain/                SQLite/domain modules (items, tags, collection, stats, metadata, images, import/export, SSRF)
  mcp/                   pzz-link MCP tools + private/public Streamable HTTP apps
  web/                   Hono SSR viewer routes and Hono JSX views
public/                  stylesheet, progressive JS, favicon, Geist woff2 files + OFL licence
tests/                   config, domain, MCP HTTP client, server, web, property/Tear/TLA model tests
scripts/                 pzz toolbox scripts, font sync (fonts:sync), MCP verification helper and db:init
docs/                    ADRs, screenshots
.agents/skills/          project-local agent skills (pzz toolbox + pzz-link)
lat.md/                  architecture knowledge graph
```

## Security

The viewer and optional public MCP are intentionally public and read-only: the public MCP has no token, no write tools and a `query_only` database connection. The private MCP is the only write path, requires a bearer token and is gated by `PZZ_LINK_MCP_ENABLE_WRITE`; keep it on TLS behind your reverse proxy and never commit `.env` or a real database. See [SECURITY.md](SECURITY.md) for the threat model and reporting process.

## Licence

[MIT](LICENSE) © 2026 bc1pzzfnxl.

Bundled third-party assets: [Geist](https://vercel.com/font) (Geist Sans, Geist Mono, Geist Serif, Geist Pixel) by Vercel is distributed under the SIL Open Font License 1.1. The four variable woff2 files in `public/fonts/` are copied from the pinned `geist` npm package (`bun run fonts:sync`); the licence ships at `public/fonts/Geist-LICENSE.txt`. Typography decisions are recorded in [ADR 0004](docs/adr/0004-geist-typography.md).
