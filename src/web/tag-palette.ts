import type { Collection } from "../domain/types.ts";

const DEG = Math.PI / 180;
const LIGHT_BASE_L = 0.56;
const DARK_BASE_L = 0.78;
const LIGHT_L_MIN = 0.42;
const LIGHT_L_MAX = 0.62;
const DARK_L_MIN = 0.68;
const DARK_L_MAX = 0.86;
const CHROMA_RATIO = 0.78;
const DEPTH_OFFSETS = [0.055, -0.05, 0.035, -0.07, 0.045];

export type TagColors = { light: string; dark: string };

function normalizeHue(hue: number): number {
  return ((hue % 360) + 360) % 360;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function linearToSrgb(value: number): number {
  if (value <= 0.0031308) return 12.92 * value;
  return 1.055 * value ** (1 / 2.4) - 0.055;
}

function srgbToLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function oklabToLinearSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function inSrgbGamut(L: number, C: number, hue: number): boolean {
  const [r, g, b] = oklabToLinearSrgb(L, C * Math.cos(hue * DEG), C * Math.sin(hue * DEG));
  return [r, g, b].every((channel) => channel >= -1e-6 && channel <= 1 + 1e-6);
}

/** Largest OKLCH chroma that stays inside sRGB at a given lightness and hue. */
export function maxSrgbChroma(L: number, hue: number): number {
  let low = 0;
  let high = 0.4;
  for (let step = 0; step < 40; step += 1) {
    const mid = (low + high) / 2;
    if (inSrgbGamut(L, mid, hue)) low = mid;
    else high = mid;
  }
  return low;
}

/** Convert OKLCH to a #rrggbb sRGB hex value. */
export function oklchToHex(L: number, C: number, hue: number): string {
  const [r, g, b] = oklabToLinearSrgb(L, C * Math.cos(hue * DEG), C * Math.sin(hue * DEG));
  const bytes = [r, g, b].map((channel) => {
    const encoded = clamp(linearToSrgb(clamp(channel, 0, 1)), 0, 1);
    return Math.round(encoded * 255)
      .toString(16)
      .padStart(2, "0");
  });
  return `#${bytes.join("")}`;
}

function relativeLuminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) throw new Error(`Invalid hex color: ${hex}`);
  const raw = match[1] as string;
  const channels = [0, 2, 4].map((offset) =>
    srgbToLinear(Number.parseInt(raw.slice(offset, offset + 2), 16) / 255),
  );
  return (
    0.2126 * (channels[0] as number) +
    0.7152 * (channels[1] as number) +
    0.0722 * (channels[2] as number)
  );
}

/** WCAG 2.x contrast ratio between two #rrggbb colors. */
export function contrastRatio(a: string, b: string): number {
  const left = relativeLuminance(a);
  const right = relativeLuminance(b);
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}

function depthLightnessOffset(depth: number): number {
  if (depth <= 0) return 0;
  return DEPTH_OFFSETS[(depth - 1) % DEPTH_OFFSETS.length] as number;
}

export type Placement = { hue: number; depth: number };

function assignTagColors(collection: Collection): Map<number, Placement> {
  const placements = new Map<number, Placement>();
  const roots = collection.children.get(0) ?? [];
  const rootCount = roots.length;
  const visited = new Set<number>();

  const visit = (tagId: number, hue: number, span: number, depth: number): void => {
    if (visited.has(tagId)) return;
    visited.add(tagId);
    placements.set(tagId, { hue: normalizeHue(hue), depth });
    const children = (collection.children.get(tagId) ?? []).filter(
      (childId) => !visited.has(childId),
    );
    if (children.length === 0) return;
    const childSpan = span / children.length;
    for (const [index, childId] of children.entries()) {
      const offset = (index - (children.length - 1) / 2) * childSpan;
      visit(childId, hue + offset, childSpan, depth + 1);
    }
  };

  if (rootCount > 0) {
    const rootSpan = 360 / rootCount;
    for (const [index, rootId] of roots.entries()) {
      visit(rootId, index * rootSpan, rootSpan, 0);
    }
  }

  // Defensive fallback for malformed/orphaned tags so every tag still gets a color.
  const leftovers = [...collection.tags.keys()]
    .filter((id) => !placements.has(id))
    .sort((a, b) => {
      const pathA = collection.paths.get(a) ?? "";
      const pathB = collection.paths.get(b) ?? "";
      return pathA.localeCompare(pathB);
    });
  for (const [index, tagId] of leftovers.entries()) {
    const hue = leftovers.length > 0 ? (index * 360) / leftovers.length : 0;
    placements.set(tagId, { hue, depth: 0 });
  }
  return placements;
}

function colorAt(hue: number, depth: number, theme: "light" | "dark"): string {
  const base = theme === "light" ? LIGHT_BASE_L : DARK_BASE_L;
  const min = theme === "light" ? LIGHT_L_MIN : DARK_L_MIN;
  const max = theme === "light" ? LIGHT_L_MAX : DARK_L_MAX;
  const L = clamp(base + depthLightnessOffset(depth), min, max);
  const C = maxSrgbChroma(L, hue) * CHROMA_RATIO;
  return oklchToHex(L, C, hue);
}

/** Deterministic hue/depth placement for every tag (exported for tests). */
export function tagPlacements(collection: Collection): Map<number, Placement> {
  return assignTagColors(collection);
}

/** Deterministic OKLCH categorical palette for every tag in the collection. */
export function tagPalette(collection: Collection): Map<number, TagColors> {
  const placements = assignTagColors(collection);
  const palette = new Map<number, TagColors>();
  for (const [tagId, placement] of placements) {
    palette.set(tagId, {
      light: colorAt(placement.hue, placement.depth, "light"),
      dark: colorAt(placement.hue, placement.depth, "dark"),
    });
  }
  return palette;
}

/** CSS generated per collection, loaded as an external file to respect the strict CSP. */
export function renderTagPaletteCss(collection: Collection): string {
  const palette = tagPalette(collection);
  const lines = ["/* Generated from the live tag tree. Read-only; no inline styles. */"];
  for (const [tagId, colors] of palette) {
    lines.push(`.tag-dot[data-tag-id="${tagId}"] { background-color: ${colors.light}; }`);
  }
  lines.push("");
  for (const [tagId, colors] of palette) {
    lines.push(
      `html.dark-mode .tag-dot[data-tag-id="${tagId}"] { background-color: ${colors.dark}; }`,
    );
  }
  return `${lines.join("\n")}\n`;
}
