# ADR 0008 — Client-side instant search and category switching

- Status: accepted (amends [ADR 0003](0003-web-ssr-minimal-ui.md))
- Date: 2026-12-24

## Context

The server-rendered viewer was already fast on the server (8–11 ms for 2,000
bookmarks), but every category click and every submitted search still performed
a full document navigation. The locked Playwright proof measured a 214 ms median
category click and 194 ms Enter-to-results at 150 ms RTT; typing in the search
box produced no live updates at all. Document navigation and the submit step,
not SQLite, were the interaction bottleneck.

## Decision

- Keep the server-rendered routes, HTML and no-JS behaviour unchanged. Each list,
  search, category and detail page embeds an inert JSON snapshot of the
  collection in `<template id="pzz-data">` via `clientBootstrap` in
  `src/web/views.tsx`. It is data, not executable script: the CSP stays
  `script-src 'self'` and the only `<script>` elements remain `theme.js` and
  `app.js`.
- `public/app.js` reads the snapshot once and progressively enhances `/`,
  `/?untagged=1`, `/tag/<path>` and `/search?q=`: search filters and ranks in
  memory on every `input` event; category links swap the list locally; tag chips,
  the brand link and history back/forward use the same renderer. The URL is kept
  in sync (`pushState` for list navigation, `replaceState` for search typing).
  Infinite scroll appends local pages from the same snapshot, with the existing
  network `?partial=1` path retained as a fallback.
- Search result scoring/order and list row markup mirror `src/web/app.tsx` and
  `src/web/views.tsx` (title 3, description/comments 2, URL 1, tie by id
  descending). The locked proof compares client results against the SSR
  baseline on fixed and held-out queries/categories.
- Text responses (HTML, JSON, CSS, JS) are gzip-compressed in `createWebApp` when
  the client accepts gzip, keeping the embedded snapshot small in transfer.
- The locked proof lives in `bench/instant-ui/` (Playwright devDependency only;
  no runtime dependency). It measures category click → painted, per-keystroke
  search → painted and time-to-ready at 150 ms RTT on a fixed 2,000-bookmark
  fixture.

## Consequences

- Interactions no longer wait for a network round trip or document navigation
  after the page is ready; the proof baseline improved from 203.5 ms to about
  13–15 ms median interaction latency, with 30/30 search prefixes updating live.
- Pages carry the snapshot (about 680 KB raw / 32 KB gzip on the synthetic
  fixture; real text may compress less). First-load HTML is larger than before,
  so first-load ready time is tracked as `ready_ms` in the proof.
- Without JavaScript, every URL still renders the same server-side page and
  search/category links work normally.
- `app.js` now contains the list/search renderer as well as the theme, drawer,
  open-tag state, image fallback and infinite-scroll code; changes to search
  ranking or row markup must be mirrored in both `src/web/` and `public/app.js`
  and verified by `sh bench/instant-ui/run.sh`.
