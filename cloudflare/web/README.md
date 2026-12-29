# pzz-link viewer on Workers (web/R2 track)

Squelette du viewer SSR et du service d'images R2 pour Cloudflare Workers
(plan Free uniquement). Ce dossier fait partie du déploiement de production sur `https://pzz-link.bc1pzzfnxl.com`.

- `src/index.ts` — entrée Worker (`fetch`), délègue à `createWebApp()`.
- `src/app.tsx` — routes GET/HEAD, cache, 405, délégation aux vues.
- `src/views.tsx` — rendu SSR Hono JSX (parité visuelle avec `src/web/views.tsx`).
- `src/db.ts` — requêtes D1 ciblées (pagination SQL, recherche, sidebar batch).
- `src/sidebar.ts` — arbre de tags, compteurs distincts, snapshot cacheable.
- `src/images.ts` + `src/ssrf.ts` — clé R2 SHA-256, service `/img/:id`, garde SSRF Workers.
- `src/cache.ts` — Cache API (`caches.default`) + cache mémoire pour les tests.
- `test/` — tests Bun avec D1 (SQLite en mémoire), R2 et cache simulés.
- `../legacy/web.wrangler.toml` — config Wrangler archivée (bindings D1/R2, Assets, vars) ; non active. Le Worker actif est le Worker unique `pzz-link` configuré par `cloudflare/cloudflare.config.ts` (avec `runWorkerFirst` pour `/mcp*` et `/mcp-private*`).

```sh
cd cloudflare/web
bun run test
bun run typecheck
```

La conception, l'audit, les limites Free et les dépendances D1/MCP sont dans
[`cloudflare/docs/web-r2.md`](../docs/web-r2.md).

## Current behaviour notes (2026-12-29)

- `INSTANT_UI=off` keeps the full inline snapshot out of pages, but `public/app.js` now provides a debounced server-backed live search fallback against `/search?q=…&partial=1`; partial responses include `meta` and `remaining`. Clearing the query restores the pre-search view (home, Untagged or tag page); a direct `/search` load falls back to All bookmarks.
- The top bar includes an `Add MCP` button next to `Theme` when `MCP_PUBLIC_ENABLED` is not explicitly disabled. Its dialog opens on a `Setup to agent` tab with a copyable setup prompt, plus a `Config` tab with copyable public MCP client JSON derived from `SITE_URL` (or the request origin); the private endpoint and token are never exposed.

## SEO and discovery (2026-12-29)

- Every page emits canonical/Open Graph/Twitter metadata (`og-default.png` fallback, `/img/:id` on bookmarks with an image); search/untagged/404 are `noindex, follow`.
- `/robots.txt` (`Allow: /` + sitemap), `/sitemap.xml` and `/llms.txt` are Worker routes cached with ETag/304 and scoped by `VERSION` (`1.4.2`). No RSS feed; the public MCP is the agent feed.
