# Workers MCP module (`cloudflare/mcp/`)

Stateless Streamable HTTP MCP endpoints for the Cloudflare Workers deployment of pzz-link.

| Route | Auth | Tools |
| --- | --- | --- |
| `POST /mcp` | none (public, read-only) | 9 (`MCP_PUBLIC_TOOL_NAMES`) |
| `POST /mcp-private` | `Authorization: Bearer <MCP_PRIVATE_TOKEN>` | 18 (`MCP_TOOL_NAMES`), write gate `MCP_WRITE_ENABLED` |

## Integration contract

The active deployment is the **single Worker `pzz-link`** (`cloudflare/src/index.ts`),
which imports `handleMcpRequest`/`mcpHealth` before the viewer fallback and routes
`/healthz`, `/mcp` and `/mcp-private`. `cloudflare.config.ts` sets
`runWorkerFirst: ["/mcp", "/mcp/*", "/mcp-private", "/mcp-private/*"]` so the
Assets layer never serves those paths. No Workers Routes are needed.

This folder still ships a standalone Worker (`worker.ts` + archived
`cloudflare/legacy/mcp.wrangler.toml`, name `pzz-link-mcp`) as a fallback; it is
not deployed by cf. `/healthz` returns `mcpHealth(env)` (booleans only, never
secrets).

```ts
import { handleMcpRequest, mcpHealth } from "./mcp/index.ts";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const mcp = await handleMcpRequest(request, env);
    if (mcp) return mcp;
    // ... viewer, assets, /healthz (can include mcpHealth(env))
  },
};
```

`handleMcpRequest` returns `null` for any path other than `/mcp`, `/mcp-private` and
their sub-paths (which get a JSON 404, never a redirect or HTML fallback).

## Bindings

| Name | Kind | Default | Purpose |
| --- | --- | --- | --- |
| `DB` | D1 binding | required | pzz-link schema (`items`, `tags`, `items_tags`) |
| `MCP_PRIVATE_TOKEN` | Worker secret | none → private returns 503 | current bearer token |
| `MCP_PRIVATE_TOKEN_PREVIOUS` | Worker secret | none | previous token accepted during rotation |
| `MCP_WRITE_ENABLED` | var | `"false"` | write gate for `/mcp-private` (`true`/`1`/`yes`/`on`) |
| `MCP_PUBLIC_ENABLED` | var | enabled | set `false` to disable `/mcp` |
| `MCP_RESPONSE_MODE` | var | `"json"` | `"sse"` returns `text/event-stream` POST responses (legacy raw scripts) |
| `MCP_VERSION` | var | `"1.4.0"` | reported by `pzz_link_status` |
| `MCP_SITE_URL` | var | request origin | reported by `pzz_link_status` as `base_url` |

Secrets are never stored in this repo or in the archived `wrangler.toml`; set them
with the Cloudflare dashboard, `cf workers secrets update MCP_PRIVATE_TOKEN --worker pzz-link`
(and `MCP_PRIVATE_TOKEN_PREVIOUS` during rotation), or for previews
`cf previews deploy --secrets-file <file>` (file outside the repo, mode 600).

## Files

- `worker.ts` — standalone Worker entry (`/healthz` + `handleMcpRequest`), fallback only; active entry is `cloudflare/src/index.ts`.
- `../legacy/mcp.wrangler.toml` — archived Worker scaffold (D1 binding, vars; secrets set via cf/dashboard); not used by cf.
- `handler.ts` — routing, auth, headers, stateless transport per request.
- `auth.ts` — bearer extraction, SHA-256 constant-time compare, rotation, write gate.
- `server.ts` — `McpServer` with the 18/9 tool registrations and schemas.
- `read.ts` / `write.ts` — D1-backed tool implementations (parity with `src/domain/`).
- `collection.ts` — D1 snapshot loader + pure tag/item helpers.
- `metadata.ts` — Workers metadata fetch (reduced SSRF guard; see `cloudflare/docs/mcp.md`).
- `types.ts`, `d1.ts`, `errors.ts`, `url.ts`, `time.ts` — shared types/helpers.
- `tests/d1-mock.ts` — in-memory D1 mock on `bun:sqlite` with the Faved schema/seed.
- `tests/mcp.test.ts` — transport/auth/tool tests.
- `tests/dev-server.ts` — local Bun server (mock D1) for `scripts/verify-mcp.ts` and Hermes.
- `tests/hermes-smoke.py` — Hermes Python MCP client smoke test.

## Checks

```sh
bun test cloudflare/mcp/tests/mcp.test.ts
cd cloudflare && bun run typecheck && bun run test   # Worker unique (bun-types)
./node_modules/.bin/tsc -p cloudflare/mcp/tsconfig.json

# Client compatibility against the local mock server:
MCP_PRIVATE_TOKEN=<local-test-token> PORT=18090 bun cloudflare/mcp/tests/dev-server.ts
PZZ_LINK_MCP_ACCESS=public  PZZ_LINK_MCP_URL=http://127.0.0.1:18090/mcp        bun run mcp:verify
PZZ_LINK_MCP_ACCESS=private PZZ_LINK_MCP_URL=http://127.0.0.1:18090/mcp-private PZZ_LINK_MCP_TOKEN=<local-test-token> bun run mcp:verify
MCP_URL=http://127.0.0.1:18090/mcp-private MCP_TOKEN=<local-test-token> \
  <hermes-venv-python> cloudflare/mcp/tests/hermes-smoke.py
```

See `cloudflare/docs/mcp.md` for the audit, design rationale, client unknowns and risks.
