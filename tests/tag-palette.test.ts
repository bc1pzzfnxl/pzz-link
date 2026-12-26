import { describe, expect, test } from "bun:test";
import { loadCollection } from "../src/domain/collection.ts";
import type { Collection, TagRow } from "../src/domain/types.ts";
import {
  contrastRatio,
  renderTagPaletteCss,
  tagPalette,
  tagPlacements,
} from "../src/web/tag-palette.ts";
import { createFixture } from "./helpers.ts";

function collectionFromFixture(): Collection {
  const fixture = createFixture();
  try {
    return loadCollection(fixture.db);
  } finally {
    fixture.cleanup();
  }
}

function syntheticCollection(rootCount: number): Collection {
  const tags = new Map<number, TagRow>();
  const paths = new Map<number, string>();
  const children = new Map<number, number[]>();
  for (let index = 0; index < rootCount; index += 1) {
    const id = index + 1;
    const title = `Root ${String(index + 1).padStart(2, "0")}`;
    tags.set(id, {
      id,
      title,
      description: "",
      color: "gray",
      parent: 0,
      pinned: 0,
      created_at: null,
      updated_at: null,
    });
    paths.set(id, title);
    children.set(id, []);
    children.set(0, [...(children.get(0) ?? []), id]);
  }
  return { items: [], tags, paths, children };
}

describe("tag color palette", () => {
  test("gives every tag a deterministic light and dark color", () => {
    const collection = collectionFromFixture();
    const first = tagPalette(collection);
    const second = tagPalette(collection);
    expect(first.size).toBe(collection.tags.size);
    for (const tag of collection.tags.values()) {
      const colors = first.get(tag.id);
      expect(colors).toBeDefined();
      expect(colors?.light).toMatch(/^#[0-9a-f]{6}$/);
      expect(colors?.dark).toMatch(/^#[0-9a-f]{6}$/);
      expect(colors).toEqual(second.get(tag.id));
      expect(colors?.light).not.toBe(colors?.dark);
    }
    expect(renderTagPaletteCss(collection)).toBe(renderTagPaletteCss(collection));
  });

  test("spaces root hues evenly and brings them closer as roots grow", () => {
    const collection = collectionFromFixture();
    const placements = tagPlacements(collection);
    const roots = collection.children.get(0) ?? [];
    expect(roots).toHaveLength(5);
    const rootHues = roots.map((id) => placements.get(id)?.hue ?? Number.NaN);
    for (const [index, hue] of rootHues.entries()) {
      expect(hue).toBeCloseTo(index * 72, 6);
    }

    const five = tagPlacements(syntheticCollection(5));
    const ten = tagPlacements(syntheticCollection(10));
    const gapFive = Math.abs((five.get(2)?.hue ?? 0) - (five.get(1)?.hue ?? 0));
    const gapTen = Math.abs((ten.get(2)?.hue ?? 0) - (ten.get(1)?.hue ?? 0));
    expect(gapFive).toBeCloseTo(72, 6);
    expect(gapTen).toBeCloseTo(36, 6);
    expect(gapTen).toBeLessThan(gapFive);
  });

  test("keeps child hues within the parent sector and varies depth tone", () => {
    const collection = collectionFromFixture();
    const placements = tagPlacements(collection);
    const dev = placements.get(1);
    const tooling = placements.get(2);
    const db = placements.get(3);
    const localDev = placements.get(4);
    expect(dev?.depth).toBe(0);
    expect(tooling?.depth).toBe(1);
    expect(db?.depth).toBe(2);
    expect(localDev?.depth).toBe(2);
    expect(tooling?.hue).toBe(dev?.hue);
    // Siblings share the parent sector and are ordered by their stable title order.
    const siblingOffset = Math.abs((db?.hue ?? 0) - (localDev?.hue ?? 0));
    expect(siblingOffset).toBeGreaterThan(0);
    expect(siblingOffset).toBeLessThan(360 / 5);
    const palette = tagPalette(collection);
    expect(palette.get(2)?.light).not.toBe(palette.get(1)?.light);
  });

  test("every generated dot passes 3:1 contrast against light and dark surfaces", () => {
    const collection = collectionFromFixture();
    const palette = tagPalette(collection);
    for (const colors of palette.values()) {
      if (!colors) continue;
      expect(contrastRatio(colors.light, "#ffffff")).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(colors.light, "#fafafa")).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(colors.dark, "#111111")).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(colors.dark, "#141416")).toBeGreaterThanOrEqual(3);
    }
    const many = tagPalette(syntheticCollection(24));
    for (const colors of many.values()) {
      if (!colors) continue;
      expect(contrastRatio(colors.light, "#ffffff")).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(colors.dark, "#111111")).toBeGreaterThanOrEqual(3);
    }
  });

  test("emits external CSS keyed by tag id without inline styles", () => {
    const collection = collectionFromFixture();
    const css = renderTagPaletteCss(collection);
    for (const tag of collection.tags.values()) {
      expect(css).toContain(`.tag-dot[data-tag-id="${tag.id}"]`);
      expect(css).toContain(`html.dark-mode .tag-dot[data-tag-id="${tag.id}"]`);
    }
    expect(css).not.toContain("<");
    expect(css).not.toContain("style=");
    expect(css).toContain("Generated from the live tag tree");
  });
});
