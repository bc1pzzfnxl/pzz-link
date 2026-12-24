# Contributing to PZZ Link

Thanks for considering a contribution! PZZ Link (package `pzz-link`) is a small Bun/TypeScript project: a read-only SSR bookmark viewer and an integrated **PZZ Link MCP** server over a bookmark SQLite database.

## Development setup

```bash
bun install
bun run typecheck
bun run lint
bun test
bun run lat:check
# or everything at once:
bun run check
```

- Bun 1.4+ (1.5 recommended).
- No network is needed for tests. They create temporary bookmark databases and never touch a real collection.
- For manual testing, point `PZZ_LINK_DB_PATH` / `PZZ_LINK_IMAGE_DIR` at a **copy** of a bookmark data directory and set a throwaway `PZZ_LINK_MCP_TOKEN`. Never commit real databases, exports, `.env` files or tokens.
- `bun run dev` starts `src/server.ts` in watch mode; `bun run dev:portless` uses [portless](https://www.npmjs.com/package/portless) for a named local URL.
- `bun run fonts:sync` re-copies the Geist woff2 files from the pinned `geist` devDependency.

## Project rules

1. **Interface copy and docs are in English.** Every static string rendered by the viewer (headings, labels, ARIA labels, placeholders, empty states, page titles) and all repository docs, comments and commit messages are written in English. Bookmark content keeps its stored language. Typography follows ADR 0004: Geist Serif titles, Geist Sans body/UI, Geist Mono metadata, Geist Pixel wordmark only; keep body and search-input text at 16px.
2. **The viewer must stay read-only.** Do not add POST/PUT/PATCH/DELETE routes to `src/web/`. The web app always opens SQLite `readonly` + `query_only` and may only write to the image cache; it must never open the writer connection. All bookmark/tag mutations belong in MCP tools backed by `src/domain/`, and the write connection is opened only when the private MCP server and write gate are both enabled.
3. **Keep the public MCP read-only.** `PZZ_LINK_MCP_PUBLIC_ENABLED` defaults to false. When enabled, the public endpoint has no bearer token and must register only `MCP_PUBLIC_TOOL_NAMES` read tools (no write tools, no `fetch_url_metadata`), receive only the `readonly` + `query_only` reader, and report `write_enabled:false`/`role:"reader"`. The private endpoint must always require `PZZ_LINK_MCP_TOKEN`.
4. **Keep the PZZ Link MCP contract stable.** Tool names, input fields, defaults, response envelopes, `PZZ Link MCP` server name and SSE/session behaviour are a compatibility promise for agent clients. `pzz_link_status` is the only renamed status tool. Additive changes are fine; breaking changes need an ADR and a major version bump. The private endpoint keeps the 18-tool contract; the public endpoint exposes only the documented read-only subset.
5. **Branding is PZZ Link.** New user-facing copy, docs, compose/env defaults and MCP naming use **PZZ Link** / **PZZ Link MCP** and `PZZ_LINK_*` variables. `FAVED_*` env names are legacy read-only fallbacks only; "Faved" may appear solely to describe the inherited database schema (`faved.db`) and migration history.
6. **Keep the bookmark schema untouched.** `items`, `tags`, `items_tags` and `users` remain compatible with existing bookmark databases so a deployment can roll back. Schema changes require an ADR and a migration plan.
7. **Do not copy the legacy PHP URL decoding quirk.** URL and image fields are returned raw; normalise only for comparison (see `src/domain/url.ts`).
8. **Security is part of the change.** Any new outbound fetch must go through `src/domain/ssrf.ts` (`fetchPublic`), with timeouts and a byte limit. Never weaken the write gate, token check, image type gate (SVG stays rejected) or local-path gate.
9. **Update the docs in the same change.** Behaviour changes belong in `lat.md/`, `README.md`, the glossary and, for decisions that are costly to reverse, a new ADR in `docs/adr/`. Run `bun run lat:check`.
10. **Use the project's local skills.** `.agents/skills/` contains the pzz toolbox skills (lat, portless, Wish, deepsec, Tear, TLA-ts, glyph-kit) plus `pzz-link` for working with the PZZ Link MCP tools.

## Commits and pull requests

- Conventional Commits: `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`. One focused change per commit.
- Branch from `main` as `feat/<slug>`, `fix/<slug>` or `chore/<slug>`.
- Before opening a PR run `bun run check` and describe what changed, why, and how it was verified.
- Never commit secrets, `.env*` files (except `.env.example`), real databases, image caches, exports or personal bookmark data.
- Public repository content must be safe to publish: use synthetic data in screenshots, tests and issues.

## Code map

| Area | Files |
|---|---|
| Entry point / DB connections | `src/server.ts`, `src/config.ts` |
| Read model | `src/domain/collection.ts`, `src/domain/types.ts`, `src/domain/url.ts` |
| Bookmarks | `src/domain/items.ts` |
| Tags / folders | `src/domain/tags.ts` |
| Stats / duplicates | `src/domain/stats.ts` |
| Metadata / images / SSRF | `src/domain/metadata.ts`, `src/domain/images.ts`, `src/domain/ssrf.ts` |
| Import / export | `src/domain/import-export.ts` |
| PZZ Link MCP | `src/mcp/server.ts`, `src/mcp/http.ts` (private + public read-only modes) |
| Viewer | `src/web/app.tsx`, `src/web/views.tsx`, `public/` |

Thanks for helping keep PZZ Link small, fast and safe.
