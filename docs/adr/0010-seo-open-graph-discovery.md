# ADR 0010 — SEO, Open Graph and agent discovery

- Status: Accepted — 2026-12-29
- Related: [README](../../README.md), [ADR 0003](0003-web-ssr-minimal-ui.md), [ADR 0007](0007-public-and-private-mcp.md), [ADR 0008](0008-client-side-instant-ui.md)

## Context

The public viewer is a curated IT watch with descriptions and tags, but pages had only a generic meta description and title: no canonical URLs, no Open Graph/Twitter cards, no sitemap, no app-owned robots.txt and no machine-readable discovery file. The production site runs on Cloudflare Workers and the repository also ships the Bun self-hosted viewer; both should expose the same discovery metadata. The site must stay scrape-friendly, strictly read-only, with the strict CSP (`script-src 'self'`) unchanged.

RSS/Atom was considered and rejected for now: the public read-only MCP endpoint (`/mcp`) already serves as the machine-readable feed for agents.

## Decision

- Both viewers (`src/web/` and `cloudflare/web/`) emit the same `<head>` metadata:
  - `meta description`, `meta robots` (`index, follow` by default; `noindex, follow` on `/search`, `/?untagged=1`, partial requests and 404);
  - absolute canonical URL built from `SITE_URL` (Cloudflare previews fall back to the request origin); canonical strips `from`, `page`, tracking params and search queries;
  - Open Graph (`og:title`, `og:description`, `og:url`, `og:type`, `og:site_name`, `og:image`, `og:image:alt`, dimensions when known) and Twitter `summary_large_image` tags;
  - `<link rel="sitemap">` and `<link rel="alternate" type="text/plain" href="/llms.txt">`.
- Default Open Graph image is a committed static `public/og-default.png` (`1200×630`) with the `pzz-link` wordmark, the `IT WATCH` label, the English description `A public, read-only IT watch of apps, tools and resources, sorted and chosen by hand.` and the production URL. Page titles are server-rendered; no dynamic image generation is done on Workers (Free plan CPU/risk). Bookmark pages with an image use the existing versioned `/img/:id?v=…` as `og:image`; others use the default card.
- Discovery routes in both viewers:
  - `GET /robots.txt` — `User-agent: *`, `Allow: /`, `Sitemap: <site>/sitemap.xml`;
  - `GET /sitemap.xml` — home, every tag page and every bookmark canonical URL (bookmark `lastmod` from `updated_at || created_at`, date only); no search/untagged URLs;
  - `GET /llms.txt` — short Markdown/plain summary with the site description, public MCP endpoint and read-only tool names, site/sitemap links and main root categories with descriptions.
- Cloudflare discovery responses use Cache API with ETag/304 and include `VERSION` in cache keys; `VERSION` is bumped per deploy (`1.4.2` for this change). The strict CSP stays unchanged and no inline JSON-LD is emitted.
- The locked SSR baseline `bench/instant-ui/baseline.sha256` was recaptured with approval (`wish-lock: approved`) because the shared `<head>` markup changed.

## Consequences

- Search engines and social previews get complete metadata, stable canonical URLs and a sitemap; agents get `/llms.txt` plus the existing public MCP and prompt in the `Add MCP` dialog.
- Bookmark pages without images and all listing pages share one branded OG card instead of generating per-page raster images on Workers.
- The Bun and Cloudflare viewers keep matching head markup; `cloudflare/web/test/parity.test.ts` compares them.
- `public/og-default.png` is a new static asset served by the Bun static allowlist and Workers Assets.
- Tests cover meta/canonical/robots/OG output, `noindex` routes, the discovery endpoints, ETag/304 on Workers, and 405 on non-GET methods.
