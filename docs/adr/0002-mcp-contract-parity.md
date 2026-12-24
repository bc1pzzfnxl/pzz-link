# ADR 0002 — PZZ Link MCP tool contract

- Status: accepted
- Date: 2026-12-24
- Updated: 2026-12-24 (PZZ Link identity and `pzz_link_status`)

## Context

Agents (MCP clients, scripts) originally used `faved-mcp` v0.1.2. They depend on the transport shape: `POST /mcp`, `Authorization: Bearer …`, `Accept: application/json, text/event-stream`, `Mcp-Session-Id`, SSE `data:` lines, 18 tools with stable input fields/defaults, and the `{ok, data}` / `{ok:false, code, message, details?}` envelope in `structuredContent` and `content[0].text`. The replacement server is now branded **PZZ Link MCP** and should not present itself as Faved.

## Decision

- Reimplement all 18 tools in TypeScript with stable names and input schemas:
  `pzz_link_status`, `list_bookmarks`, `get_bookmark`, `search_bookmarks`, `list_tags`, `get_tag`, `collection_stats`, `find_duplicates`, `fetch_url_metadata`, `add_bookmark`, `update_bookmark`, `delete_bookmarks`, `tag_bookmarks`, `create_tag`, `update_tag`, `delete_tag`, `import_bookmarks`, `export_bookmarks`.
- The MCP server advertises the name **`PZZ Link MCP`** and PZZ Link instructions. The only renamed tool is the status tool: `faved_status` → `pzz_link_status` (its data fields are unchanged, with `username:"pzz-link"` and the PZZ Link version).
- Environment variables are now `PZZ_LINK_*` (`PZZ_LINK_MCP_TOKEN`, `PZZ_LINK_MCP_ENABLE_WRITE`, `PZZ_LINK_MCP_ALLOW_LOCAL_PATHS`, `PZZ_LINK_MCP_TIMEOUT`, `PZZ_LINK_MCP_PORT`, `PZZ_LINK_MCP_HOST`, `PZZ_LINK_DB_PATH`, `PZZ_LINK_IMAGE_DIR`, `PZZ_LINK_IMAGE_MAX_BYTES`, `PZZ_LINK_PAGE_MAX_BYTES`). Legacy `FAVED_*` names are still read as fallbacks when the new name is absent, so migrating deployments keep working; new configs use only `PZZ_LINK_*`.
- Use the official TypeScript MCP SDK (`@modelcontextprotocol/sdk`) with `WebStandardStreamableHTTPServerTransport` in stateful session mode. The private endpoint checks the bearer token in constant time and refuses to start without one; the optional public read-only endpoint is intentionally token-free and is covered by [ADR 0007](0007-public-and-private-mcp.md).
- View tools are always available. Write tools are gated by `PZZ_LINK_MCP_ENABLE_WRITE`; when disabled they answer `{ok:false, code:"write_disabled"}` as a normal tool result, not a transport error. Destructive tools default to `dry_run=true`.
- Preserve read order (`items` by `id DESC`, tag links by `tag_id ASC`) so exports and `get_tag` bookmark lists are stable and comparable with the legacy server.

Documented deliberate differences from the legacy `faved-mcp` v0.1.2:

1. **PZZ Link identity.** Server name `PZZ Link MCP`, tool `pzz_link_status` instead of `faved_status`, `PZZ_LINK_*` env names, Markdown export title `# PZZ Link export`. No Faved naming in responses or instructions.
2. **No user accounts.** Writes are authorised by the bearer token plus the write gate only; there is no login/role check against the `users` table. `pzz_link_status` reports `role:"owner"|"reader"` from the write gate.
3. **Raw URL fields.** `url` and `image` are returned as stored in SQLite, not `urldecode`d. URLs containing percent-encoded or plus-sign query values keep their original form instead of having the query mangled.
4. **Import result shape.** `import_bookmarks` always returns `{imported, skipped, tags}` for HTML, Pocket ZIP and JSON.
5. **`update_tag` / `create_tag` falsy parent.** As in the legacy server, `parent: 0` / `null` / `""` leaves the parent unchanged (cannot move a tag to the root via that field).
6. **No GET SSE resumability event store.** Sessions are in-memory, so a server restart invalidates sessions and clients initialize again.
7. **`list_tags` counts** keep the legacy rule (sum of per-tag direct counts), while the web sidebar counts distinct bookmarks. `get_tag(...).bookmarks` totals count distinct bookmarks.
8. **HTTP health service** on the MCP port is `pzz-link-mcp`.

## Consequences

- Existing MCP clients keep working after the server upgrade when their config points at the same `/mcp` URL and token; tool references to `faved_status` must switch to `pzz_link_status`. A server-key/tool-prefix rename (`faved` → `pzz_link`) is a client config change.
- The contract is test-locked in `tests/mcp.test.ts` (18 tool names, schema required fields, SSE/session flow, envelopes, write gate, server name).
- Future tools can be added; renaming/removing tools or changing field semantics requires an ADR and version bump.
