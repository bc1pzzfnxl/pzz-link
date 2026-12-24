# ADR 0006 — Audit hardening: conditional writer, atomic bookmark writes, same-origin back links

- Status: accepted (amended by [ADR 0007](0007-public-and-private-mcp.md) for the private/public MCP split)
- Date: 2026-12-24

## Context

A Tear/TLA-ts audit of the MCP ↔ SQLite boundary and the public viewer found four classes of problems:

1. `add_bookmark` checked deduplication before an `await fetchMetadata()`, so two concurrent calls for the same URL could both insert; `update_bookmark` read the row before its metadata await, so concurrent updates could overwrite each other's fields.
2. The `from` back-link parameter accepted any string starting with `/` except `//`; `/\evil.example` passes that check but browsers resolve it to `https://evil.example/`.
3. `openDatabases` always opened a read-write connection and enabled WAL even when the MCP server was disabled or the write gate was off, so a viewer-only deployment still wanted a writable SQLite file.
4. Lower-severity gaps: `withTransaction` accepted async callbacks, `loadCollection` ran multiple `SELECT`s without a read transaction, image cache temp files used a collision-prone timestamp name, and async guards had no tests.

## Decision

- Open the read-write connection and enable WAL only when the MCP server is enabled (`PZZ_LINK_MCP_PORT > 0`) and writes are enabled (`PZZ_LINK_MCP_ENABLE_WRITE=true`). The viewer always uses a `readonly` + `query_only` connection. When writes are disabled, the MCP app also receives the `query_only` reader, giving `requireWrite` a database-level backstop.
- Re-check dedupe inside the insert transaction in `addBookmark` after the metadata await, and re-read the item row inside the transaction in `updateBookmark` before applying partial updates.
- Keep `withTransaction` synchronous-only: reject `AsyncFunction` callbacks and callbacks returning a thenable.
- Run `loadCollection` inside a read transaction so items, tags and links come from one snapshot.
- Validate `from` with WHATWG `new URL(from, requestOrigin)` and accept it only when the resolved origin equals the request origin; emit only `pathname + search + hash`.
- Write cached images through a `randomUUID()` temp filename before atomic rename.

## Consequences

- Viewer-only and write-disabled deployments never open a writer and never change the database's journal mode; WAL exists only on write-enabled deployments.
- Concurrent `add_bookmark` calls for the same URL leave at most one row; concurrent partial `update_bookmark` calls no longer lose fields.
- Back links cannot leave the viewer origin, including through backslash normalization.
- An accidental async `withTransaction` callback fails loudly instead of committing partially outside the transaction.
- The viewer remains read-only at the HTTP and SQLite levels (it still writes to its image cache directory on `GET /img/:id`).
- Verified by `tests/mcp-db.tear.ts` and `tests/add-bookmark.tla.ts` models plus unit/HTTP tests in `tests/domain.test.ts`, `tests/web.test.ts` and `tests/server.test.ts`.
