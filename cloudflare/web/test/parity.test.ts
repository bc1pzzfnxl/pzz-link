import { describe, expect, test } from "bun:test";
import { loadCollection } from "../../../src/domain/collection.ts";
import { createWebApp as createBunWebApp } from "../../../src/web/app.tsx";
import { renderTagPaletteCss as renderBunTagCss } from "../../../src/web/tag-palette.ts";
import { buildSidebarModel as buildBunSidebarModel } from "../../../src/web/views.tsx";
import { makeConfig } from "../../../tests/helpers.ts";
import { loadSidebarSnapshot } from "../src/db.ts";
import { buildSidebarModel, buildTagTree, type TagRow } from "../src/sidebar.ts";
import { renderTagPaletteCss } from "../src/tag-palette.ts";
import { createHarness } from "./helpers.ts";

function stripTemplate(html: string): string {
  return html.replace(/<template id="pzz-data">[\s\S]*?<\/template>/, "");
}

function stripWorkerMcpUi(html: string): string {
  return html
    .replace(/<div class="topbar-actions">([\s\S]*?)<\/div>/, "$1")
    .replace(/<button type="button" class="mcp-add-btn"[\s\S]*?<\/button>/, "")
    .replace(/<dialog id="mcp-dialog"[\s\S]*?<\/dialog>/, "");
}

describe("parity with the Bun viewer", () => {
  test("sidebar paths, counts and totals match on the fixture", async () => {
    const h = createHarness({ cache: null });
    try {
      const collection = loadCollection(h.sqlite);
      const bunModel = buildBunSidebarModel(collection, null);
      const snapshot = await loadSidebarSnapshot(h.db);
      const model = buildSidebarModel(snapshot, null);

      expect(model.totalItems).toBe(bunModel.totalItems);
      expect(model.untaggedCount).toBe(bunModel.untaggedCount);
      for (const [tagId, path] of collection.paths) {
        expect(model.paths.get(tagId)).toBe(path);
      }
      for (const [tagId, count] of bunModel.counts) {
        expect(model.counts.get(tagId)).toBe(count);
      }
      for (const [parent, children] of collection.children) {
        expect(model.children.get(parent)).toEqual(children);
      }
      expect(model.pinnedRoots).toEqual(bunModel.pinnedRoots);
      expect(model.otherRoots).toEqual(bunModel.otherRoots);
    } finally {
      h.cleanup();
    }
  });

  test("generated tag palette CSS is byte-identical", async () => {
    const h = createHarness({ cache: null });
    try {
      const collection = loadCollection(h.sqlite);
      const tree = buildTagTree(
        (collection.tags.size > 0 ? [...collection.tags.values()] : []) as TagRow[],
      );
      const ours = renderTagPaletteCss(tree);
      const bun = renderBunTagCss({ ...collection, items: [] } as never);
      expect(ours).toBe(bun);
    } finally {
      h.cleanup();
    }
  });

  test("home HTML matches the Bun viewer once the inline snapshot is removed", async () => {
    const h = createHarness({ cache: null, vars: { SITE_URL: "http://localhost:8080" } });
    try {
      const config = makeConfig("/tmp", { dbPath: "/tmp/pzz-link.parity.db" });
      const bunApp = createBunWebApp({ db: h.sqlite, config });
      const bunHtml = stripTemplate(await (await bunApp.request("/")).text());
      const oursHtml = await (await h.request("/")).text();
      expect(stripWorkerMcpUi(oursHtml)).toBe(bunHtml);
    } finally {
      h.cleanup();
    }
  });

  test("search result order matches the Bun viewer", async () => {
    const h = createHarness({ cache: null });
    try {
      const config = makeConfig("/tmp", { dbPath: "/tmp/pzz-link.parity.db" });
      const bunApp = createBunWebApp({ db: h.sqlite, config });
      for (const q of ["agents", "sql", "font", "example"]) {
        const bunHtml = await (await bunApp.request(`/search?q=${q}`)).text();
        const oursHtml = await (await h.request(`/search?q=${q}`)).text();
        const titles = (html: string) =>
          [...html.matchAll(/<a class="item-title" href="\/bookmark\/(\d+)\?/g)].map((m) => m[1]);
        expect(titles(oursHtml)).toEqual(titles(bunHtml));
      }
    } finally {
      h.cleanup();
    }
  });
});
