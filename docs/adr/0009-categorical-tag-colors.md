# ADR 0009 — Generated categorical tag colors

- Status: Accepted — 2026-12-26
- Related: [README](../../README.md), [ADR 0003](0003-web-ssr-minimal-ui.md), [ADR 0008](0008-client-side-instant-ui.md)

## Context

The viewer shows a dot beside each tag in the sidebar and in tag chips. Faved stores only seven color names (`gray`, `green`, `red`, `yellow`, `aqua`, `white`, `black`), and on the real collection 98 of 103 tags were `gray` (11 of 16 roots had no color). The schema and the MCP `update_tag` color picker must remain Faved-compatible, so the viewer cannot rely on the stored field to give every category a useful color.

The viewer also runs under a strict CSP (`style-src 'self'`) and has a locked SSR baseline (`bench/instant-ui/baseline.sha256`), so inline styles are not allowed and HTML changes need a baseline recapture.

## Decision

The viewer derives a deterministic categorical palette from the live tag tree and leaves `tags.color` untouched in SQLite and MCP:

- Root categories (sorted by title, stable for the collection snapshot) get OKLCH hues evenly spaced over 360°: `hue_i = i * 360 / N`. With few roots, colors are far apart; as roots are added, the spacing shrinks naturally.
- Every child subdivides its parent's hue sector by its stable sibling order (`childSpan = parentSpan / childCount`), so siblings get closer hues as their count grows while staying in the parent family.
- Depth changes OKLCH lightness with a small alternating offset, keeping parent and child distinguishable even with a single child. Chroma is a fixed proportion of each hue's sRGB-gamut maximum at that lightness.
- Light and dark values are generated separately; dots are validated at ≥3:1 contrast against the viewer surfaces. Labels remain beside every dot, so color is never the only carrier of meaning.
- `src/web/tag-palette.ts` produces `#rrggbb` values and a CSS stylesheet keyed by `data-tag-id`. `GET /tags.css` serves it externally with `Cache-Control: no-store`, so the strict CSP stays intact and no inline styles are needed. Both SSR and client-side rendering only emit `<span class="tag-dot" data-tag-id="…">`; the client snapshot does not duplicate palette logic.
- The parser/formatter stays untouched; the stored Faved color and the MCP contract remain compatible.

## Consequences

- Every tag (all 103 at the time of this decision) has a visible color dot; roots stay distinct, subfolders form visible families, and the palette adapts automatically to taxonomy changes.
- Viewer dots no longer show the stored Faved `tags.color` value; that value still round-trips through MCP and exports. This is a deliberate display choice, not a schema change.
- `/tags.css` is a read-only GET route generated from the read snapshot; it is compressed like other text responses and is not a navigation page.
- The SSR HTML changes (new `data-tag-id` attributes and `<link rel="stylesheet" href="/tags.css">`), so the locked baseline `bench/instant-ui/baseline.sha256` was recaptured with `wish-lock: approved`.
- Tests cover root spacing, parent-sector containment, deterministic light/dark values, 3:1 contrast, CSS selectors, CSP-compatible route headers, client-side chips and read-only 405 behaviour.
