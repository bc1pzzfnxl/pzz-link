---
name: pzz-link
description: >-
  Use when working with PZZ Link: adding, updating, tagging or searching
  bookmarks through its integrated PZZ Link MCP server, or maintaining the
  read-only viewer and its bookmark SQLite database. Triggers on "pzz-link",
  "PZZ Link", "PZZ Link MCP", "add bookmark", "save link to favorites",
  "bookmark triage", "tag this link", "import bookmarks", "export bookmarks".
---

# PZZ Link — bookmark viewer + MCP

PZZ Link is two surfaces over one bookmark SQLite database (Faved schema):

- **Viewer** (`UI_PORT`, default 8080): public, strictly read-only. Never add or
  edit bookmarks in the website or in the database by hand to work around it.
- **Private PZZ Link MCP** (`PZZ_LINK_MCP_ENABLED=true`, `PZZ_LINK_MCP_PORT`
  default 8090, path `/mcp`, server name `PZZ Link MCP`): the only write path.
  Streamable HTTP, stateful sessions (`Mcp-Session-Id`), bearer token
  `PZZ_LINK_MCP_TOKEN` required. Exposes all 18 tools; writes also require
  `PZZ_LINK_MCP_ENABLE_WRITE=true`.
- **Public PZZ Link MCP** (`PZZ_LINK_MCP_PUBLIC_ENABLED`, default `false`,
  `PZZ_LINK_MCP_PUBLIC_PORT` default 8091, path `/mcp`): optional read-only
  surface with **no token**. Exposes only 9 read data tools (no writes, no
  `fetch_url_metadata`) and a query-only SQLite reader; callers see
  `write_enabled:false`/`role:"reader"`. It cannot add, edit or delete.

Keep the endpoint URL and token in the client configuration (for example
`mcp_servers.<name>.url` and `Authorization: Bearer ${PZZ_LINK_MCP_TOKEN}`),
never in the repository. Legacy `FAVED_*` environment names are still read as
fallbacks on the server, but new configs use `PZZ_LINK_*`.

## Workflow: file a link

1. **Check for an existing bookmark** before adding anything:
   - `get_bookmark(url="<url>")` — exact/normalised URL match returns the newest
     matching item.
   - `find_duplicates(scope?)` or `search_bookmarks(query="<domain or title>")`
     for a duplicate stored under another URL. If the link is a secondary
     reference to an existing bookmark, add it to that bookmark's description
     with `update_bookmark` instead of creating a new row.
2. **Read metadata** with `fetch_url_metadata(url="<url>")` (title, description,
   image). Never invent a title or image. `fetch_url_metadata` is SSRF-guarded
   and refuses private/loopback hosts.
3. **Resolve categories** with `get_tag(tag="<path>")` and `list_tags()`. Tag
   paths are slash-separated and resolved case-insensitively; a bare title is
   only accepted when it is unique. Prefer an existing folder; use
   `create_tag(title="<Path>")` only when a new folder is really needed.
4. **Add the bookmark** with `add_bookmark(url, title, description, comments,
   tags=["Folder/Sub"], dedupe="error", create_missing_tags=false)`.
   - `dedupe="error"` (default) returns `{ok:false, code:"duplicate",
     details:{id,title}}`; treat that as "already filed" and stop.
   - `dedupe="return_existing"` returns the existing id.
   - `create_missing_tags=false` avoids silently inventing folders.
5. **Verify** with `get_bookmark(id=...)` and check `tag_paths` contains the
   expected path(s). Do not retry a write blindly after a timeout: read first
   with `get_bookmark` / `search_bookmarks` to avoid duplicates.
6. Reply concisely to the user with the bookmark title and its tag path(s).

## Workflow: retag or edit

- `tag_bookmarks(ids=[...], add=[...])`, `remove=[...]` or `replace=[...]`
  (exactly one mode per call). `replace` sets the exact tag set for every item
  in `ids`; `add`/`remove` keep the rest. Verify the resulting `tag_paths`.
- `update_bookmark(id=... or url=..., title?, description?, comments?, image?,
  new_url?, tags?, refetch_metadata?, create_missing_tags=false)`. Passing
  `tags` replaces the whole tag set; omit it to leave tags untouched. An empty
  `image` clears the bookmark's image (and its cached image directory). Passing
  `refetch_metadata=true` re-fetches title/description/image from the page.
- `update_tag(tag, title?, description?, color?, pinned?, parent?)`: rename,
  recolor (`gray`, `green`, `red`, `yellow`, `aqua`, `white`, `black`), pin or
  move a tag and its subtree. A falsy `parent` (`0`, `null`, `""`) leaves the
  parent unchanged; moving under itself or a descendant is refused.

## Workflow: delete (destructive)

- Always dry-run first: `delete_bookmarks(ids=[...])` (default
  `dry_run=true`) or `delete_tag(tag, mode="detach"|"delete_items")`, inspect
  the result, then repeat with `dry_run=false`.
- `delete_tag` with `mode="detach"` keeps bookmarks and removes only the folder
  subtree; `mode="delete_items"` also deletes bookmarks that were only in that
  subtree. `delete_bookmarks` removes rows and cached image directories.
- `pzz_link_status()` reports the mode: `write_enabled:false` or
  `role:"reader"` means write tools answer `{ok:false,
  code:"write_disabled"}`. Do not bypass the MCP by editing SQLite directly.

## Import / export

- `export_bookmarks(format="json"|"csv"|"markdown", scope?, include_metadata?)`
  — pure read; safe for backups. JSON is canonical (version 1).
- `import_bookmarks(format="json"|"html"|"pocket_zip", content_base64=...,
  source_name="browser"|"Raindrop.io")` — returns
  `{imported, skipped, tags}`. Prefer `content_base64`; server-side `path`
  inputs only work when `PZZ_LINK_MCP_ALLOW_LOCAL_PATHS=true`. JSON import does
  not dedupe. HTML import adds `Imported from <source>` to every bookmark and
  mirrors Netscape folders; Pocket ZIP mirrors collections, status and tags.
- Import and add tools never fetch metadata per imported bookmark; run
  `update_bookmark(refetch_metadata=true)` afterwards only if needed.

## Reference: the tools

Private MCP (18 tools): read-only: `pzz_link_status`, `list_bookmarks`, `get_bookmark`,
`search_bookmarks`, `list_tags`, `get_tag`, `collection_stats`,
`find_duplicates`, `fetch_url_metadata`, `export_bookmarks`.

Write (gated): `add_bookmark`, `update_bookmark`, `delete_bookmarks`,
`tag_bookmarks`, `create_tag`, `update_tag`, `delete_tag`, `import_bookmarks`.

Public MCP (9 tools): `pzz_link_status`, `list_bookmarks`, `get_bookmark`,
`search_bookmarks`, `list_tags`, `get_tag`, `collection_stats`,
`find_duplicates`, `export_bookmarks`. `fetch_url_metadata` and every write
tool are private-only and absent from the public endpoint.

Responses are `{ok:true, data}` or `{ok:false, code, message, details?}` in
both `structuredContent` and JSON `content[0].text`. Pagination clamps `limit`
to 1..200 (default 50).

## Raw HTTP fallback

If a client's tool registry does not expose the PZZ Link MCP tools, call the
same tool names over JSON-RPC without touching SQLite:

```bash
# 1) initialize and keep the mcp-session-id response header
curl -sS -D /tmp/headers.txt -H "Authorization: Bearer $PZZ_LINK_MCP_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -X POST "$MCP_URL" --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"agent","version":"1"}}}'
SID=$(grep -i '^mcp-session-id:' /tmp/headers.txt | tr -d '\r' | awk '{print $2}')
# 2) send notifications/initialized with -H "Mcp-Session-Id: $SID"
# 3) POST tools/call or tools/list with the same headers; responses are SSE ("data: {...}") or JSON.
```

## Maintenance notes for PZZ Link itself

- The bookmark schema (`items`, `tags`, `items_tags`, `users`) is shared with
  the existing Faved data format; keep it untouched. Run `bun run check`
  (typecheck, lint, tests, `lat:check`) before finishing any change.
- The viewer must stay read-only (`src/web/`); all writes live in `src/domain/`
  behind private MCP tools. The public MCP must never receive the writer or
  register write/fetch tools; its allowlist is `MCP_PUBLIC_TOOL_NAMES`. See
  `lat.md/` and `docs/adr/` before changing behaviour.
- For fresh self-hosting or `.env` configuration, use the
  `.agents/skills/pzz-link-setup/SKILL.md` checklist (`bun run db:init` can
  create an empty database).
- User-facing brand is **PZZ Link**; the MCP server advertises `PZZ Link MCP`
  and the status tool is `pzz_link_status`.
