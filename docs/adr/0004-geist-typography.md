# ADR 0004 — Geist family typography and English interface copy

- Status: accepted
- Date: 2026-12-24
- Supersedes: the Departure Mono typography choice from the initial 0.1.0 build

## Context

The first build set every page in Departure Mono, a single-weight pixel monospace. It was distinctive but slowed reading across long descriptions, notes, dates and form controls, and one family at one weight flattened the hierarchy. The author's blog already uses the Geist family. We want a readable editorial pairing that still feels technical and minimal, using all four Geist variants from the official `geist` npm package ([vercel.com/font](https://vercel.com/font)), and the reader-facing copy must be English.

## Decision

Use the four Geist families — **Geist Sans**, **Geist Mono**, **Geist Serif** and **Geist Pixel** — each for one job. Files come from `geist@1.10.0` (OFL 1.1), are copied to `public/fonts/` by `bun run fonts:sync`, and ship with `public/fonts/Geist-LICENSE.txt`; `geist` stays a devDependency so production images carry only the four woff2 files.

| Role | Face | Size / weight / leading | Application |
|---|---|---|---|
| Titles | **Geist Serif** (variable, 400 only) | 28–36px page titles, 30–40px detail titles; 400; line-height 1.15; tracking −0.015em / −0.02em; `text-wrap: balance` | `h1` page and detail titles. Never bolded or synthesized. |
| Body & UI | **Geist Sans** (variable, 100–900) | Body 16px / 1.55–1.65; bookmark links 17px / 500; buttons, nav and controls 14–15px / 500 | Descriptions, notes, sidebar links, buttons, form input (`1rem` on every viewport so iOS Safari does not zoom), pagination. `text-wrap: pretty` on reading text; prose capped at `65ch`. |
| Metadata & labels | **Geist Mono** (variable, 100–900) | 13px meta / dates / domains; 12px chips, counts and overlines; 400–500; uppercase overlines at `0.05em` | Dates, hosts, tag chips, counters, page meta, sidebar counts, "Pinned"/"Categories"/"Description"/"Notes" overlines, pager status, footer. `font-variant-numeric: tabular-nums` on counts, dates and page numbers. |
| Accent | **Geist Pixel** (variable, 500) | 18px desktop / 17px mobile; 500 | The `PZZ Link` wordmark only. Never body copy, headings or metadata. Falls back to Geist Mono. |

Supporting rules:

- Sizes use `rem` and a small semantic scale (`--text-label` through `--text-display`), line-heights are unitless, tracking uses `em`, and fallback stacks are declared per family. Font smoothing is set once on `html`; `font-synthesis: none` is not used because every requested weight/style exists in the loaded faces or is intentionally absent.
- Only Geist Sans (`Geist-Variable.woff2`) and Geist Serif (`GeistSerifVF.woff2`) are preloaded; all four use `font-display: swap` and `Cache-Control: immutable`. Combined payload is about 229 KB.
- Interface copy, ARIA labels, placeholders, empty states and page titles are English (`<html lang="en">`); bookmark/tag content stays as stored. Colors remain the blog palette from ADR 0003.

## Consequences

- Titles read as editorial Serif, body copy as neutral Sans, technical metadata as Mono and the brand as a single Pixel accent — a clear four-level hierarchy without adding weights to any one family.
- Font payload grows from one 22 KB file to four files (69 + 71 + 49 + 39 KB); only three faces are needed above the fold (Pixel and Mono swap in quickly).
- Visual checks (desktop/mobile, light/dark, long title wrapping) are covered by the regenerated screenshot and `tests/web.test.ts`; `bun run check` guards the English copy strings and font routes.
- Changing fonts again means updating `scripts/sync-fonts.ts`, `public/style.css`, `src/web/views.tsx` preloads, `src/web/app.tsx` static routes, the tests, this ADR and the screenshot.
