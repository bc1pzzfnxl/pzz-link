# ADR 0003 — Server-rendered viewer, zero client framework

- Status: accepted (amended by [ADR 0008](0008-client-side-instant-ui.md) for the client-side instant list/search enhancement)
- Date: 2026-12-24

## Context

The viewer should feel as light as possible on a Raspberry Pi and mobile, be strictly read-only, and keep the author's blog-like monochrome light/dark palette and restrained editorial feel. The collection is small (hundreds of bookmarks, tens of tags), so a client-side application and API layer would add weight without benefit. Interface copy is written in English, like the rest of the project (typography is decided separately in [ADR 0004](0004-geist-typography.md)).

## Decision

- Render every page on the server with Bun + Hono JSX (`src/web/app.tsx`, `src/web/views.tsx`). No React/Vite bundle, no build step.
- Use the `PublicDir` static route allowlist for CSS, two tiny scripts, favicon and the self-hosted woff2 fonts; never expose arbitrary files.
- Enforce a strict CSP (`default-src 'self'`, no inline scripts or inline event handlers). The only JavaScript is:
  - `theme.js` (synchronous, before CSS) to apply the light/dark class from `localStorage` key `theme` or system preference, and
  - `app.js` (deferred) for the theme toggle, mobile sidebar drawer, persisting open tag folders in `localStorage` (`pzz-link:open-tags`), broken-image placeholders, progressive infinite scroll (the `Load more` link remains a no-JS fallback to the next `?page=` page) and the instant list/search enhancement described in [ADR 0008](0008-client-side-instant-ui.md) (local search and category rendering from an inert `<template>` snapshot, with URL/history sync).
- Sidebar categories use native `<details>/<summary>` with a CSS `+`/`−` marker. Server-rendered ancestors of the active tag are `open`; client JS restores other previously opened branches. Pinned root tags appear first in a "Pinned" section, the rest under "Categories". Sidebar counts are distinct bookmarks per subtree.
- Use the blog's light/dark color tokens: light `#ffffff` background, `#111111` headings, `#374151` text, `#e5e7eb` borders; dark `#111111` background, `#ffffff` headings, `#d1d5db` text, `#27272a` borders. Sharp-to-4px radii, uppercase mono micro-labels, compact rows separated by hairlines.
- Serve item images through `GET /img/:id` (proxying and caching as described in ADR 0001). Image responses carry `nosniff` and a restrictive CSP.
- Routes: `/`, `/?untagged=1`, `/tag/<path>`, `/search?q=`, `/bookmark/<id>?from=…`, `/img/<id>`, `/tags.css`, `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/healthz`. Everything else: 404 page for GET/HEAD, 405 with `Allow: GET, HEAD` for any other method.
- Every static UI string — headings, labels, ARIA labels, placeholders, empty states, page titles — is English (`<html lang="en">`). Bookmark and tag content keeps the language stored in SQLite.

## Consequences

- First paint needs only HTML, one CSS file and the preloaded font files; interaction works with JS disabled except the theme toggle, drawer, remembered sidebar state and progressive loading (which falls back to numbered pages).
- No hydration or client-side state library to maintain; interactive list/search behaviour is a progressive-enhancement script (see [ADR 0008](0008-client-side-instant-ui.md)), and adding more later means extending that small script or reconsidering this ADR.
- The `from` query parameter is validated to a same-site absolute path before being used as the back link, preventing open-redirect/back-link abuse.
- Typography and font licensing live in [ADR 0004](0004-geist-typography.md).
