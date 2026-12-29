# Legacy Wrangler configs (archived)

These two files are the former standalone Worker configs, renamed out of
`cloudflare/web/wrangler.toml` and `cloudflare/mcp/wrangler.toml`:

- `web.wrangler.toml` — former `pzz-link-web` viewer Worker;
- `mcp.wrangler.toml` — former `pzz-link-mcp` MCP Worker.

They are **not** used by the single `pzz-link` Worker. The active deployment
is configured by `cloudflare/cloudflare.config.ts` and built from
`cloudflare/src/index.ts` (cf 1.4.0 + `@cloudflare/vite-plugin`). Keeping the
files under a non-`wrangler.toml` name ensures cf and Workers Builds never
prefer Wrangler over `cloudflare.config.ts`.

They remain valid standalone Wrangler configs (paths adjusted to `../web/` and
`../mcp/`) for reference or an emergency rollback to two Workers. Nothing here
is deployed by this repository.
