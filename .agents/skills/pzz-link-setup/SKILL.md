---
name: pzz-link-setup
description: >-
  Configure and self-host pzz-link from a fresh checkout or Docker deployment.
  Use when installing pzz-link, onboarding a new bookmark database, writing or
  reviewing its .env file, choosing public/private MCP endpoints, setting the
  public SITE_URL, configuring a reverse proxy, or checking a self-hosted
  instance before going live. Triggers on "setup pzz-link", "self-host",
  "configure .env", "deploy pzz-link", "new pzz-link instance", "environment
  variables", "MCP URL", "reverse proxy", "first run".
---

# pzz-link — self-host setup

pzz-link is configured **only through environment variables** (`.env` or
container environment). There is no admin panel and no runtime settings route.
Guide the user through the checklist below, ask for values that cannot be
inferred, and never put real secrets in the repository.

## 1. Gather the values that must be configured

Ask the user (or infer from an existing deployment) and confirm these before
editing `.env`:

| Setting | Environment variable | Notes |
| --- | --- | --- |
| Public viewer URL | `SITE_URL` | **Required in practice.** Full origin users type, e.g. `https://bookmarks.example.com` (no trailing `/mcp`). Reported by `pzz_link_status`. |
| Bookmark database | `PZZ_LINK_DB_PATH` | Default `./data/faved.db`. Must be in the Faved-compatible schema (`items`, `tags`, `items_tags`, `users`) or created empty with `bun run db:init`. |
| Image cache | `PZZ_LINK_IMAGE_DIR` | Default `<dirname(dbPath)>/img`. Must be writable; existing `<dir>/<item_id>/<md5(url)>.<ext>` cache is reused. |
| Viewer bind | `UI_HOST`, `UI_PORT` | Default `127.0.0.1:8080`; use `0.0.0.0` in Docker. `UI_PORT=0` disables the viewer. |
| Site name | `SITE_NAME` | Default `pzz-link`. |
| Private MCP switch | `PZZ_LINK_MCP_ENABLED` | Default `true`. Set `false` if no private MCP should listen. |
| Private MCP address | `PZZ_LINK_MCP_HOST`, `PZZ_LINK_MCP_PORT` | Default `127.0.0.1:8090` (`0.0.0.0` in Docker). `PZZ_LINK_MCP_PORT=0` also disables it. |
| Private MCP token | `PZZ_LINK_MCP_TOKEN` | **Mandatory when private MCP is enabled.** Generate with `openssl rand -hex 32`. Clients send `Authorization: Bearer <token>`. |
| Private write gate | `PZZ_LINK_MCP_ENABLE_WRITE` | Default `false` (read-only calls only). Set `true` only when agents should add/edit/delete/import. |
| Local import paths | `PZZ_LINK_MCP_ALLOW_LOCAL_PATHS` | Default `false`. Leave false for remote agents; imports should use `content_base64`. |
| Public MCP switch | `PZZ_LINK_MCP_PUBLIC_ENABLED` | Default `false`. Set `true` only if the collection should be readable by anyone without a token. |
| Public MCP address | `PZZ_LINK_MCP_PUBLIC_HOST`, `PZZ_LINK_MCP_PUBLIC_PORT` | Default `127.0.0.1:8091` (`0.0.0.0` in Docker); must differ from `PZZ_LINK_MCP_PORT` when both listeners are enabled. |
| Timeouts/limits | `PZZ_LINK_MCP_TIMEOUT`, `PZZ_LINK_IMAGE_MAX_BYTES`, `PZZ_LINK_PAGE_MAX_BYTES` | Optional; defaults 15 s, 8 MiB, 2 MiB. |

If the user does not have an existing bookmark database, create an empty one:

```bash
bun run db:init
```

`db:init` creates parent directories, writes the Faved-compatible schema and
refuses to overwrite an existing database. For an existing Faved/pzz-link
data directory, point `PZZ_LINK_DB_PATH` and `PZZ_LINK_IMAGE_DIR` at it instead.

## 2. Produce the `.env`

```bash
cp .env.example .env
# edit .env, then restrict permissions:
chmod 600 .env
```

Minimal private-only configuration (recommended default):

```env
PZZ_LINK_DB_PATH=./data/faved.db
PZZ_LINK_IMAGE_DIR=./data/img
SITE_URL=https://bookmarks.example.com
UI_HOST=127.0.0.1
UI_PORT=8080
PZZ_LINK_MCP_ENABLED=true
PZZ_LINK_MCP_HOST=127.0.0.1
PZZ_LINK_MCP_PORT=8090
PZZ_LINK_MCP_TOKEN=<generate with openssl rand -hex 32>
PZZ_LINK_MCP_ENABLE_WRITE=false
PZZ_LINK_MCP_PUBLIC_ENABLED=false
```

If the user wants a public read-only MCP as well:

```env
PZZ_LINK_MCP_PUBLIC_ENABLED=true
PZZ_LINK_MCP_PUBLIC_HOST=127.0.0.1
PZZ_LINK_MCP_PUBLIC_PORT=8091
```

The public endpoint has **no token by design**: it exposes only 9 read data
tools, uses a `query_only` SQLite connection and never exposes write tools or
`fetch_url_metadata`. Enable it only when the bookmark data itself is public.
Never put `.env`, tokens, databases or image caches in git.

## 3. URLs to give the user

- Viewer: `SITE_URL` (local: `http://127.0.0.1:8080/`) and health
  `http://127.0.0.1:8080/healthz` → `{"ok":true,"service":"pzz-link"}`
- Private MCP: `https://<private-mcp-host>/mcp` (local:
  `http://127.0.0.1:8090/mcp`) with `Authorization: Bearer <PZZ_LINK_MCP_TOKEN>`;
  health `/healthz` → `{"ok":true,"service":"pzz-link-mcp"}`
- Public MCP (only if enabled): `https://<public-mcp-host>/mcp` (local:
  `http://127.0.0.1:8091/mcp`), no auth header; health `/healthz` →
  `{"ok":true,"service":"pzz-link-mcp-public"}`
- `SITE_URL` is the **viewer** public URL, not an MCP URL. If the viewer sits
  behind a reverse proxy, set `SITE_URL` to the HTTPS origin and proxy the MCP
  hostnames separately.

Example client config for the private endpoint:

```yaml
mcp_servers:
  pzz_link:
    url: https://mcp-private.example.com/mcp
    headers:
      Authorization: Bearer ${PZZ_LINK_MCP_TOKEN}
    enabled: true
```

## 4. Run and verify

Local Bun:

```bash
bun install
bun run start        # or: bun run dev (watch mode)
```

Docker:

```bash
# compose.yaml uses PZZ_LINK_MCP_TOKEN / PZZ_LINK_MCP_ENABLE_WRITE from .env
# data directory must be writable by uid 1000 (container user "bun")
# If the mounted data directory has no database yet:
docker compose run --rm pzz-link bun run db:init
docker compose up -d --build
docker compose logs -f
```

Smoke checks after startup:

```bash
curl -fsS http://127.0.0.1:8080/healthz
# private MCP (token required; never writes):
PZZ_LINK_MCP_ACCESS=private \
PZZ_LINK_MCP_URL=http://127.0.0.1:8090/mcp \
PZZ_LINK_MCP_TOKEN=... \
bun run mcp:verify

# public MCP (only if enabled; no token):
PZZ_LINK_MCP_ACCESS=public \
PZZ_LINK_MCP_URL=http://127.0.0.1:8091/mcp \
bun run mcp:verify
```

## 5. Reverse proxy and TLS

- Terminate HTTPS at the reverse proxy; forward the viewer host to the app's
  `UI_PORT` (container port `8080`).
- Forward the private MCP host to `PZZ_LINK_MCP_PORT` (`8090`) over TLS and keep
  the bearer token on every client. Prefer a private network/VPN or IP
  allowlist if the user does not want the private endpoint internet-facing.
- Forward a separate public MCP host to `PZZ_LINK_MCP_PUBLIC_PORT` (`8091`)
  only when `PZZ_LINK_MCP_PUBLIC_ENABLED=true`. Apply rate limiting there if
  exposed to the internet.
- The compose example uses `expose`, not `ports`, for MCP; attach the reverse
  proxy to the same Docker network and do not publish the MCP ports directly.

## 6. Guardrails

- Never commit `.env`, tokens, real `*.db` files, image caches, exports or
  personal bookmark data. Verify with `git status` before sharing.
- Keep the private MCP token secret and rotate it if leaked (`openssl rand -hex 32`).
- Leave `PZZ_LINK_MCP_ENABLE_WRITE=false` until the user explicitly wants agent
  writes; destructive tools default to `dry_run=true`.
- Leave `PZZ_LINK_MCP_PUBLIC_ENABLED=false` unless public read-only MCP access is
  intentionally wanted.
- Run `bun run check` before modifying the deployment; see `README.md`,
  `SECURITY.md` and `.agents/skills/pzz-link/SKILL.md` for MCP usage.
