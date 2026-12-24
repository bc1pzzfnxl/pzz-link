# ADR 0007 — Private read/write MCP and optional public read-only MCP

- Status: accepted
- Date: 2026-12-24

## Context

PZZ Link originally exposed one bearer-token-protected MCP endpoint with 18 tools. Some deployments want to share the bookmark collection through a public MCP for reading while keeping mutations private. Others want no public MCP at all. The project is open source and configured only through environment variables; the viewer is public and strictly read-only, so an in-app admin checkbox is not acceptable.

## Decision

- Split the MCP into two independently switchable listeners in the same Bun process:
  - **Private MCP** (`PZZ_LINK_MCP_ENABLED`, default `true`; `PZZ_LINK_MCP_HOST`, `PZZ_LINK_MCP_PORT` default `8090`): keeps all 18 tools, always requires `PZZ_LINK_MCP_TOKEN`, and keeps `PZZ_LINK_MCP_ENABLE_WRITE` as the write gate. Writes use the read/write SQLite connection (WAL) only when the private listener is active and writing is enabled; otherwise the private listener shares the read-only reader.
  - **Public MCP** (`PZZ_LINK_MCP_PUBLIC_ENABLED`, default `false`; `PZZ_LINK_MCP_PUBLIC_HOST`, `PZZ_LINK_MCP_PUBLIC_PORT` default `8091`): explicitly opt-in, **no bearer token**, and exposes only `MCP_PUBLIC_TOOL_NAMES` (9 read data tools: `pzz_link_status`, `list_bookmarks`, `get_bookmark`, `search_bookmarks`, `list_tags`, `get_tag`, `collection_stats`, `find_duplicates`, `export_bookmarks`). It uses only the `readonly` + `query_only` reader, never opens a writer, and never registers write tools or outbound `fetch_url_metadata`.
- Both listeners advertise the server name `PZZ Link MCP` and keep the `{ok,data}` / `{ok:false,code,message,details?}` envelope and Streamable HTTP session/SSE behaviour. `pzz_link_status` on the public listener always reports `write_enabled:false` and `role:"reader"`.
- Configuration stays environment-only (`.env` / compose): no admin UI, no runtime toggle route, and no admin credentials. Public MCP exposure is not automatic: it requires `PZZ_LINK_MCP_PUBLIC_ENABLED=true` plus a reverse-proxy route to the public port.
- Health services are distinct: `pzz-link-mcp` (private) and `pzz-link-mcp-public` (public). The private and public ports must differ when both listeners are active.
- The private endpoint contract stays unchanged for existing clients; the public endpoint is a documented subset of the same tool schemas.

## Consequences

- Existing private MCP clients keep working with the same URL, token, 18 tools and write-gate semantics. A deployment that leaves `PZZ_LINK_MCP_PUBLIC_ENABLED=false` (the default) opens no public MCP listener.
- Public MCP callers can read the collection (including exports) but cannot mutate SQLite, trigger outbound metadata fetches, or make the process open a writer.
- Public exposure requires explicit operator action and should be rate-limited at the reverse proxy; the app intentionally does not authenticate public reads because the viewer data is public.
- `openDatabases` never opens a writer for the viewer or public MCP; disabling the private MCP also prevents WAL and writer creation even if `PZZ_LINK_MCP_ENABLE_WRITE=true`.
- Covered by `tests/mcp.test.ts` (public 9-tool allowlist, no-token access, write-tool rejection, private token requirement), `tests/config.test.ts` (flags, validation, port collision) and `tests/server.test.ts` (no writer for viewer/public/disabled-private modes).
