import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadCollection, resolveTagRef } from "../src/domain/collection.ts";
import { PzzLinkError } from "../src/domain/errors.ts";
import { detectImageType } from "../src/domain/images.ts";
import { exportBookmarks, importBookmarks } from "../src/domain/import-export.ts";
import {
  addBookmark,
  deleteBookmarks,
  getBookmark,
  listBookmarks,
  searchBookmarks,
  tagBookmarks,
  updateBookmark,
} from "../src/domain/items.ts";
import { extractMetadata } from "../src/domain/metadata.ts";
import { isPublicIp } from "../src/domain/ssrf.ts";
import {
  collectionStats,
  findDuplicates,
  pzzLinkStatus,
  titleSimilarity,
} from "../src/domain/stats.ts";
import {
  createTag,
  deleteTag,
  getTagQuery,
  listTagsQuery,
  type TagNode,
  updateTag,
} from "../src/domain/tags.ts";
import { withTransaction } from "../src/domain/time.ts";
import { normalizeUrl } from "../src/domain/url.ts";
import { createFixture, type Fixture } from "./helpers.ts";

function withFixture(fn: (fixture: Fixture) => void | Promise<void>, overrides = {}) {
  return async () => {
    const fixture = createFixture(overrides);
    try {
      await fn(fixture);
    } finally {
      fixture.cleanup();
    }
  };
}

describe("image type detection", () => {
  test("detects raster formats from magic bytes, including BMP and TIFF", () => {
    const bytes = (...values: number[]) => new Uint8Array(values);
    expect(detectImageType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe("png");
    expect(detectImageType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("jpg");
    expect(detectImageType(bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61))).toBe("gif");
    expect(detectImageType(bytes(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50))).toBe(
      "webp",
    );
    expect(detectImageType(new TextEncoder().encode("....ftypavif...."))).toBe("avif");
    expect(detectImageType(bytes(0x42, 0x4d, 0x00, 0x00))).toBe("bmp");
    expect(detectImageType(bytes(0x49, 0x49, 0x2a, 0x00))).toBe("tiff");
    expect(detectImageType(bytes(0x4d, 0x4d, 0x00, 0x2a))).toBe("tiff");
    expect(
      detectImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">')),
    ).toBeNull();
    expect(detectImageType(bytes(1, 2, 3, 4))).toBeNull();
  });
});

describe("url normalization and SSRF classification", () => {
  test("normalizeUrl strips tracking, fragments, default ports and sorts query params", () => {
    expect(normalizeUrl("HTTPS://Example.COM:443/path/?utm_source=x&b=2&a=1#frag")).toBe(
      "https://example.com/path?a=1&b=2",
    );
    expect(normalizeUrl("https://sqltype.example/?b=2&a=1")).toBe(
      normalizeUrl("https://sqltype.example?a=1&b=2"),
    );
    expect(normalizeUrl("http://example.com:8080/")).toBe("http://example.com:8080");
  });

  test("isPublicIp rejects private, loopback, link-local and mapped addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.5.4",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fe80::1",
      "fc00::1",
      "::ffff:127.0.0.1",
      "2001:db8::1",
    ]) {
      expect(isPublicIp(ip)).toBe(false);
    }
    for (const ip of [
      "1.1.1.1",
      "93.184.216.34",
      "2606:4700:4700::1111",
      "2a00:1450:4007:80e::200e",
    ]) {
      expect(isPublicIp(ip)).toBe(true);
    }
  });
});

describe("metadata extraction", () => {
  test("prefers Open Graph fields and resolves relative images", () => {
    const html = `
      <html><head>
        <title>Fallback title</title>
        <meta content="OG Title" property="og:title">
        <meta name="description" content="meta description">
        <meta property="og:description" content="OG &amp; description">
        <meta name="twitter:image" content="/card.png">
      </head><body><img src="/first.png"></body></html>`;
    expect(extractMetadata(html, "https://example.com/a/b")).toEqual({
      title: "OG Title",
      description: "OG & description",
      image: "https://example.com/card.png",
    });
  });

  test("falls back to title, meta description and first img, returning null when absent", () => {
    const html = `<title>  Plain &amp; title </title><meta name="description" content="Desc"><img src="pics/a.png">`;
    expect(extractMetadata(html, "https://example.com/page")).toEqual({
      title: "Plain & title",
      description: "Desc",
      image: "https://example.com/pics/a.png",
    });
    expect(extractMetadata("<p>nothing</p>", "https://example.com")).toEqual({
      title: null,
      description: null,
      image: null,
    });
  });
});

describe("tag queries and writes", () => {
  test(
    "tree, flat and single-tag queries include counts, children and ancestors",
    withFixture(({ db }) => {
      const collection = loadCollection(db);
      const tree = listTagsQuery(collection, "tree", true);
      expect(tree.total).toBe(10);
      const dev = (tree.tags as TagNode[]).find((node) => node.title === "Dev");
      expect(dev?.pinned).toBe(true);
      // subtree_count sums direct counts per tag, like faved-mcp (item 105 is in two Dev sub-tags).
      expect(dev?.subtree_count).toBe(3);
      expect(dev?.children[0]?.title).toBe("Tooling");
      expect(dev?.children[0]?.children.map((child) => child.title)).toEqual(["DB", "Local Dev"]);

      const flat = listTagsQuery(collection, "flat", false);
      expect(flat.tags).toHaveLength(10);
      expect(flat.tags.every((node) => !("children" in node))).toBe(true);

      const tag = getTagQuery(collection, "Dev/Tooling/DB", true);
      expect(tag.id).toBe(3);
      expect(tag.path).toBe("Dev/Tooling/DB");
      expect(tag.ancestors.map((a) => a.title)).toEqual(["Dev", "Tooling"]);
      expect(tag.children).toEqual([]);
      expect(tag.bookmarks?.total).toBe(2);
    }),
  );

  test(
    "tag resolution accepts ids, paths and unique bare titles, and refuses ambiguity",
    withFixture(({ db }) => {
      const collection = loadCollection(db);
      expect(resolveTagRef(collection, 3)).toBe(3);
      expect(resolveTagRef(collection, "3")).toBe(3);
      expect(resolveTagRef(collection, "Dev/Tooling/DB")).toBe(3);
      expect(resolveTagRef(collection, "  dev / tooling / db ")).toBe(3);
      expect(resolveTagRef(collection, "Font")).toBe(6);
      expect(() => resolveTagRef(collection, "Tooling/DB")).toThrow(PzzLinkError);
      // A root tag's path equals its title, so "DB" resolves to the root DB tag (10), not the nested one (3).
      expect(resolveTagRef(collection, "DB")).toBe(10);
      db.exec(
        "INSERT INTO tags (id, title, description, color, parent, pinned) VALUES (11, 'Shared', '', 'gray', 1, 0), (12, 'Shared', '', 'gray', 5, 0)",
      );
      try {
        resolveTagRef(loadCollection(db), "Shared");
        throw new Error("expected ambiguity");
      } catch (error) {
        expect(error).toBeInstanceOf(PzzLinkError);
        expect((error as PzzLinkError).code).toBe("ambiguous");
      }
      expect(resolveTagRef(loadCollection(db), "Design/Shared")).toBe(12);
      expect(() => resolveTagRef(collection, "Nope")).toThrow(PzzLinkError);
    }),
  );

  test(
    "createTag creates missing ancestors, applies description/color/pinned",
    withFixture(({ db }) => {
      const created = createTag(db, {
        title: "Dev/Tooling/New/Leaf",
        description: "A leaf",
        color: "aqua",
        pinned: true,
      });
      expect(created.path).toBe("Dev/Tooling/New/Leaf");
      expect(created.title).toBe("Leaf");
      const collection = loadCollection(db);
      const row = collection.tags.get(created.id);
      expect(row?.description).toBe("A leaf");
      expect(row?.color).toBe("aqua");
      expect(row?.pinned).toBe(1);
      expect(collection.tags.get(row?.parent ?? 0)?.title).toBe("New");

      const parented = createTag(db, { title: "Child", parent: "Design" });
      expect(parented.path).toBe("Design/Child");
      // Existing blank node without a description gets the supplied one.
      const described = createTag(db, { title: "Tooling", parent: "Dev", description: "Tools" });
      expect(described.path).toBe("Dev/Tooling");
      expect(loadCollection(db).tags.get(described.id)?.description).toBe("Tools");

      expect(() => createTag(db, { title: "  " })).toThrow(PzzLinkError);
      expect(() => createTag(db, { title: "X", color: "neon" })).toThrow(PzzLinkError);
    }),
  );

  test(
    "updateTag renames, moves, recolors, pins and guards cycles",
    withFixture(({ db }) => {
      const moved = updateTag(db, {
        tag: "Font",
        title: "Typography",
        parent: "Dev",
        color: "red",
        pinned: true,
      });
      expect(moved.path).toBe("Dev/Typography");
      const collection = loadCollection(db);
      const tag = collection.tags.get(6);
      expect(tag?.title).toBe("Typography");
      expect(tag?.parent).toBe(1);
      expect(tag?.color).toBe("red");
      expect(tag?.pinned).toBe(1);

      expect(() => updateTag(db, { tag: 1, parent: 2 })).toThrow(PzzLinkError);
      expect(() => updateTag(db, { tag: 1, parent: 1 })).toThrow(PzzLinkError);
      try {
        updateTag(db, { tag: "Dev/Tooling/DB", title: "Local Dev" });
      } catch (error) {
        expect((error as PzzLinkError).code).toBe("conflict");
      }
    }),
  );

  test(
    "deleteTag dry-runs, detaches tags and optionally deletes bookmarks",
    withFixture(({ db, config }) => {
      const dry = deleteTag(db, { tag: "Dev/Tooling/DB" });
      expect(dry).toEqual({ dry_run: true, tags: [3], bookmarks: 2, mode: "detach" });

      const detach = deleteTag(db, { tag: "Dev/Tooling/DB", dry_run: false });
      expect(detach.bookmarks).toBe(2);
      const after = loadCollection(db);
      expect(after.tags.has(3)).toBe(false);
      expect(after.items.find((item) => item.id === 101)?.tags).toEqual([8]);

      const deletedIds: number[] = [];
      const removed = deleteTag(
        db,
        { tag: "AI", mode: "delete_items", dry_run: false },
        {
          onDeleteItems: (ids) => deletedIds.push(...ids),
        },
      );
      expect(removed.tags).toEqual([7, 8]);
      expect(removed.bookmarks).toBe(2);
      expect(deletedIds.sort()).toEqual([101, 105]);
      const final = loadCollection(db);
      expect(final.items.map((item) => item.id).sort((a, b) => a - b)).toEqual([102, 103, 104]);
      expect(() => deleteTag(db, { tag: "AI", mode: "destroy", dry_run: false })).toThrow(
        PzzLinkError,
      );
      void config;
    }),
  );
});

describe("bookmark queries", () => {
  test(
    "listBookmarks filters by tag subtree, domain, query, dates, image and untagged",
    withFixture(({ db }) => {
      const all = listBookmarks(db);
      expect(all.total).toBe(5);
      expect(all.items.map((item) => item.id)).toEqual([105, 104, 103, 102, 101]);

      const dev = listBookmarks(db, { tag: "Dev" });
      expect(dev.items.map((item) => item.id)).toEqual([105, 101]);
      const directOnly = listBookmarks(db, { tag: "Dev", include_descendants: false });
      expect(directOnly.total).toBe(0);
      expect(listBookmarks(db, { tag: "Dev/Tooling/DB" }).items.map((item) => item.id)).toEqual([
        105, 101,
      ]);

      expect(listBookmarks(db, { domain: "github.com" }).items.map((item) => item.id)).toEqual([
        105,
      ]);
      expect(listBookmarks(db, { query: "PIXEL" }).items.map((item) => item.id)).toEqual([102]);
      expect(listBookmarks(db, { untagged: true }).items.map((item) => item.id)).toEqual([104]);
      expect(listBookmarks(db, { has_image: true }).items.map((item) => item.id)).toEqual([
        103, 101,
      ]);
      expect(
        listBookmarks(db, { created_after: "2026-01-04 00:00:00" }).items.map((item) => item.id),
      ).toEqual([105, 104, 103]);
      expect(
        listBookmarks(db, { created_before: "2026-01-03 23:59:59" }).items.map((item) => item.id),
      ).toEqual([102, 101]);
      expect(listBookmarks(db, { sort: "title_asc" }).items.map((item) => item.title)).toEqual([
        "AI Agents guide",
        "Design Font",
        "Duplicate URL",
        "TypeScript SQL",
        "Untagged item",
      ]);
      expect(listBookmarks(db, { sort: "updated_desc" }).items[0]?.id).toBe(105);
      expect(listBookmarks(db, { sort: "created_asc" }).items[0]?.id).toBe(101);
    }),
  );

  test(
    "listBookmarks paginates with clamping and has_more",
    withFixture(({ db }) => {
      const page = listBookmarks(db, { limit: 2, offset: 1 });
      expect(page.items.map((item) => item.id)).toEqual([104, 103]);
      expect(page).toMatchObject({ total: 5, limit: 2, offset: 1, has_more: true });
      const clamped = listBookmarks(db, { limit: 999 });
      expect(clamped.limit).toBe(200);
      expect(clamped.items).toHaveLength(5);
    }),
  );

  test(
    "searchBookmarks ranks title over description over URL and requires a query",
    withFixture(({ db }) => {
      const found = searchBookmarks(db, { query: "agents" });
      expect(found.items.map((item) => item.id)).toEqual([105]);
      expect(() => searchBookmarks(db, { query: "   " })).toThrow(PzzLinkError);
      expect(searchBookmarks(db, { query: "sqltype" }).items.map((item) => item.id)).toEqual([
        103, 101,
      ]);
    }),
  );

  test(
    "getBookmark reads by id or normalized URL and returns full metadata",
    withFixture(({ db }) => {
      // With duplicate URLs, the newest item (id desc order) wins, like the legacy API.
      const byUrl = getBookmark(db, { url: "https://sqltype.example/?a=1&b=2" });
      expect(byUrl.id).toBe(103);
      expect(byUrl.image).toBe("https://example.com/b.png");
      expect(byUrl.tag_paths).toEqual(["DB"]);
      const item = getBookmark(db, { id: 101 });
      expect(item.comments).toBe("first note");
      expect(item.image).toBe("https://example.com/a.png");
      expect(item.tag_paths).toEqual(["Dev/Tooling/DB", "AI/Agents"]);
      expect(getBookmark(db, { id: 105 }).tag_paths).toEqual([
        "Dev/Tooling/DB",
        "Dev/Tooling/Local Dev",
        "AI/Agents",
      ]);
      expect(() => getBookmark(db, {})).toThrow(PzzLinkError);
      expect(() => getBookmark(db, { id: 9999 })).toThrow(PzzLinkError);
    }),
  );
});

describe("bookmark writes", () => {
  test(
    "addBookmark dedupes normalized URLs, creates missing tags and validates input",
    withFixture(async ({ db, config }) => {
      await expect(
        addBookmark(db, config, {
          url: "https://sqltype.example/?b=2&a=1&utm_campaign=z",
          fetch_metadata: false,
        }),
      ).rejects.toMatchObject({
        code: "duplicate",
        details: { id: 103 },
      });
      const existing = await addBookmark(db, config, {
        url: "https://sqltype.example/?b=2&a=1&utm_campaign=z",
        fetch_metadata: false,
        dedupe: "return_existing",
      });
      expect(existing).toEqual({ id: 103, created: false, existing: true });

      const created = await addBookmark(db, config, {
        url: "https://example.org/new?utm_source=test",
        title: "New bookmark",
        description: "",
        comments: "my note",
        tags: ["Dev/Tooling/New", "Brand New Tag"],
        fetch_metadata: false,
        create_missing_tags: true,
      });
      expect(created.created).toBe(true);
      expect(created.url).toBe("https://example.org/new?utm_source=test");
      const item = getBookmark(db, { id: created.id ?? 0 });
      expect(item.title).toBe("New bookmark");
      expect(item.comments).toBe("my note");
      expect(item.description).toBe("");
      expect(item.image).toBe("");
      expect(item.tag_paths).toContain("Dev/Tooling/New");
      expect(item.tag_paths).toContain("Brand New Tag");

      const allowed = await addBookmark(db, config, {
        url: "https://sqltype.example/?b=2&a=1&utm_campaign=z",
        title: "Another copy",
        fetch_metadata: false,
        dedupe: "allow",
      });
      expect(allowed.created).toBe(true);

      await expect(
        addBookmark(db, config, { url: "ftp://example.com", fetch_metadata: false }),
      ).rejects.toMatchObject({ code: "validation" });
      await expect(
        addBookmark(db, config, {
          url: "https://example.com/x",
          fetch_metadata: false,
          dedupe: "nope",
        }),
      ).rejects.toMatchObject({ code: "validation" });
      await expect(
        addBookmark(db, config, {
          url: "https://example.com/x",
          fetch_metadata: false,
          tags: ["Nope/Tag"],
          create_missing_tags: false,
        }),
      ).rejects.toMatchObject({ code: "not_found" });
    }),
  );

  test(
    "addBookmark re-checks dedupe inside the transaction after the metadata await",
    withFixture(async ({ db, config }) => {
      const url = "http://127.0.0.1:9/concurrent-dedupe";
      const results = await Promise.allSettled([
        addBookmark(db, config, {
          url,
          title: "Concurrent A",
          fetch_metadata: true,
          dedupe: "error",
          create_missing_tags: false,
        }),
        addBookmark(db, config, {
          url,
          title: "Concurrent B",
          fetch_metadata: true,
          dedupe: "error",
          create_missing_tags: false,
        }),
      ]);
      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result) => result.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(PzzLinkError);
      expect(((rejected[0] as PromiseRejectedResult).reason as PzzLinkError).code).toBe(
        "duplicate",
      );
      expect(loadCollection(db).items.filter((item) => item.url === url)).toHaveLength(1);

      const repeat = await addBookmark(db, config, {
        url,
        title: "Concurrent C",
        fetch_metadata: true,
        dedupe: "return_existing",
        create_missing_tags: false,
      });
      expect(repeat.created).toBe(false);
      expect(repeat.existing).toBe(true);
      expect(loadCollection(db).items.filter((item) => item.url === url)).toHaveLength(1);
    }),
  );

  test(
    "updateBookmark re-reads the row inside the transaction so concurrent updates do not lose fields",
    withFixture(async ({ db, config }) => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          '<html><head><title>Fetched title</title><meta name="description" content="Fetched description"></head></html>',
          { status: 200, headers: { "content-type": "text/html" } },
        )) as unknown as typeof fetch;
      try {
        const results = await Promise.allSettled([
          updateBookmark(db, config, {
            id: 101,
            title: "Concurrent title",
            new_url: "http://93.184.216.34/",
            refetch_metadata: true,
          }),
          updateBookmark(db, config, {
            id: 101,
            comments: "Concurrent note",
            new_url: "http://93.184.216.34/",
            refetch_metadata: true,
          }),
        ]);
        expect(results.every((result) => result.status === "fulfilled")).toBe(true);
        const item = getBookmark(db, { id: 101 });
        expect(item.title).toBe("Concurrent title");
        expect(item.comments).toBe("Concurrent note");
      } finally {
        globalThis.fetch = originalFetch;
      }
    }),
  );

  test(
    "updateBookmark updates fields, replaces tags only when provided and clears cached image when removed",
    withFixture(async ({ db, config }) => {
      const cacheDir = join(config.imageDir, "101");
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(join(cacheDir, "fake.png"), "x");
      const updated = await updateBookmark(db, config, {
        id: 101,
        title: "Renamed",
        description: "New description",
        comments: "New note",
        image: "",
        tags: ["Dev/Tooling/Local Dev"],
        create_missing_tags: false,
      });
      expect(updated.title).toBe("Renamed");
      expect(updated.description).toBe("New description");
      expect(updated.comments).toBe("New note");
      expect(updated.image).toBe("");
      expect(updated.tag_ids).toEqual([4]);
      expect(updated.updated_at).not.toBeNull();
      expect(existsSync(cacheDir)).toBe(false);

      const untouchedTags = await updateBookmark(db, config, {
        url: "https://example.com/font",
        title: "Design Font v2",
      });
      expect(untouchedTags.title).toBe("Design Font v2");
      expect(untouchedTags.tag_ids).toEqual([6]);

      const cleared = await updateBookmark(db, config, { id: 102, tags: [] });
      expect(cleared.tag_ids).toEqual([]);

      await expect(updateBookmark(db, config, { id: 101, title: "  " })).rejects.toMatchObject({
        code: "validation",
      });
      await expect(
        updateBookmark(db, config, { id: 101, new_url: "notaurl" }),
      ).rejects.toMatchObject({ code: "validation" });
      await expect(updateBookmark(db, config, {})).rejects.toMatchObject({ code: "validation" });
    }),
  );

  test(
    "tagBookmarks applies add, remove and replace semantics and touches updated_at",
    withFixture(({ db }) => {
      const before = loadCollection(db).items.find((item) => item.id === 101);
      const added = tagBookmarks(db, {
        ids: [101, 103],
        add: ["Design/Font"],
        create_missing: false,
      });
      expect(added.mode).toBe("add");
      expect(added.tag_ids).toEqual([6]);
      expect(
        [...(loadCollection(db).items.find((item) => item.id === 101)?.tags ?? [])].sort(
          (a, b) => a - b,
        ),
      ).toEqual([3, 6, 8]);
      expect(
        [...(loadCollection(db).items.find((item) => item.id === 103)?.tags ?? [])].sort(
          (a, b) => a - b,
        ),
      ).toEqual([6, 10]);
      expect(loadCollection(db).items.find((item) => item.id === 101)?.updated_at).not.toBe(
        before?.updated_at,
      );

      const removed = tagBookmarks(db, { ids: [101], remove: ["AI/Agents"] });
      expect(removed.mode).toBe("remove");
      expect(
        [...(loadCollection(db).items.find((item) => item.id === 101)?.tags ?? [])].sort(
          (a, b) => a - b,
        ),
      ).toEqual([3, 6]);

      const replaced = tagBookmarks(db, {
        ids: [101, 103],
        replace: ["AI"],
        create_missing: false,
      });
      expect(replaced).toEqual({ updated: 2, mode: "replace" });
      expect(loadCollection(db).items.find((item) => item.id === 101)?.tags).toEqual([7]);
      expect(loadCollection(db).items.find((item) => item.id === 103)?.tags).toEqual([7]);

      expect(() => tagBookmarks(db, { ids: [], add: ["AI"] })).toThrow(PzzLinkError);
      expect(() => tagBookmarks(db, { ids: [101] })).toThrow(PzzLinkError);
      expect(() => tagBookmarks(db, { ids: [101], add: ["AI"], remove: ["Dev"] })).toThrow(
        PzzLinkError,
      );
      expect(() => tagBookmarks(db, { ids: [9999], add: ["AI"] })).toThrow(PzzLinkError);
      expect(() =>
        tagBookmarks(db, { ids: [101], add: ["Missing/Tag"], create_missing: false }),
      ).toThrow(PzzLinkError);
    }),
  );

  test(
    "deleteBookmarks defaults to dry run, refuses empty ids and deletes with images",
    withFixture(({ db, config }) => {
      const dry = deleteBookmarks(db, config, { ids: [101, 999] });
      expect(dry.dry_run).toBe(true);
      if (dry.dry_run) {
        expect(dry.would_delete.map((item) => item.id)).toEqual([101]);
        expect(dry.missing).toEqual([999]);
      }
      expect(loadCollection(db).items.some((item) => item.id === 101)).toBe(true);

      const cacheDir = join(config.imageDir, "101");
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(join(cacheDir, "pic.png"), "x");
      const deleted = deleteBookmarks(db, config, { ids: [101, 102], dry_run: false });
      expect(deleted).toEqual({ dry_run: false, deleted: [101, 102], missing: [] });
      expect(
        loadCollection(db)
          .items.map((item) => item.id)
          .sort((a, b) => a - b),
      ).toEqual([103, 104, 105]);
      expect(existsSync(cacheDir)).toBe(false);

      expect(() => deleteBookmarks(db, config, { ids: [] })).toThrow(PzzLinkError);
      expect(() => deleteBookmarks(db, config, { ids: [999] })).toThrow(PzzLinkError);
    }),
  );
});

describe("stats and duplicates", () => {
  test(
    "pzzLinkStatus reports counts and write capability",
    withFixture(({ db, config }) => {
      const status = pzzLinkStatus(db, config);
      expect(status).toMatchObject({
        items: 5,
        tags: 10,
        write_enabled: true,
        role: "owner",
        username: "pzz-link",
        version: "1.0.0-test",
        base_url: "http://localhost:8080",
        latest_version: "",
      });
      expect(typeof status.latency_ms).toBe("number");
      expect(pzzLinkStatus(db, { ...config, writeEnabled: false })).toMatchObject({
        write_enabled: false,
        role: "reader",
      });
    }),
  );

  test(
    "collectionStats counts folders, domains, untagged and duplicates",
    withFixture(({ db }) => {
      const stats = collectionStats(db);
      expect(stats).toMatchObject({
        items: 5,
        tags: 10,
        untagged: 1,
        without_description: 1,
        duplicate_items: 1,
        duplicate_groups: 1,
      });
      // folder counts count tag assignments, like faved-mcp/collection_stats.
      expect(stats.folders.Dev).toBe(3);
      expect(stats.folders.AI).toBe(2);
      expect(stats.folders.DB).toBe(1);
      expect(stats.top_domains["github.com"]).toBe(1);
    }),
  );

  test(
    "findDuplicates finds normalized-URL groups and optional title similarity",
    withFixture(({ db }) => {
      const result = findDuplicates(db);
      expect(result.total).toBe(1);
      expect(result.groups[0]?.keeper.id).toBe(101);
      expect(result.groups[0]?.duplicates.map((item) => item.id)).toEqual([103]);
      expect(findDuplicates(db, { scope: "AI" }).total).toBe(0);
      expect(titleSimilarity("hello world", "hello world")).toBe(1);
      expect(titleSimilarity("abc", "xyz")).toBe(0);
      expect(titleSimilarity("design font", "design fonts")).toBeGreaterThan(0.9);
    }),
  );
});

describe("import and export", () => {
  test(
    "exportBookmarks emits canonical JSON, CSV and Markdown",
    withFixture(({ db }) => {
      const json = exportBookmarks(db);
      expect(json.format).toBe("json");
      expect(json.count).toBe(5);
      const doc = JSON.parse(json.content) as {
        version: number;
        tags: { path: string }[];
        bookmarks: { title: string; tags: string[] }[];
      };
      expect(doc.version).toBe(1);
      expect(doc.tags.map((tag) => tag.path)).toContain("Dev/Tooling/DB");
      expect(doc.bookmarks[0]?.title).toBe("AI Agents guide");
      expect(doc.bookmarks[0]?.tags).toEqual([
        "Dev/Tooling/DB",
        "Dev/Tooling/Local Dev",
        "AI/Agents",
      ]);

      const scoped = exportBookmarks(db, {
        format: "json",
        scope: "Design",
        include_metadata: false,
      });
      expect(scoped.count).toBe(1);
      const scopedDoc = JSON.parse(scoped.content) as { bookmarks: Record<string, unknown>[] };
      expect(scopedDoc.bookmarks[0]?.description).toBe("");
      expect(scopedDoc.bookmarks[0]?.comments).toBe("");
      expect(scopedDoc.bookmarks[0]?.image).toBe("");

      const csv = exportBookmarks(db, { format: "csv" }).content.split("\r\n");
      expect(csv[0]).toBe("id,title,url,description,comments,image,created_at,tags");
      expect(csv.join("\n")).toContain("103,Duplicate URL,https://sqltype.example/?b=2&a=1#other");

      const markdown = exportBookmarks(db, { format: "markdown" }).content;
      expect(markdown).toContain("# PZZ Link export");
      expect(markdown).toContain("## Dev");
      expect(markdown).toContain(
        "- [TypeScript SQL](https://sqltype.example/?utm_source=x&b=2&a=1#frag)",
      );
      expect(markdown).toContain("## Unsorted");
      expect(() => exportBookmarks(db, { format: "xml" })).toThrow(PzzLinkError);
    }),
  );

  test(
    "JSON import round-trips exported bookmarks and tags",
    withFixture(({ db, config }) => {
      const exported = exportBookmarks(db, { format: "json" }).content;
      const result = importBookmarks(db, config, {
        format: "json",
        content_base64: Buffer.from(exported, "utf8").toString("base64"),
      });
      expect(result).toEqual({ imported: 5, skipped: 0, tags: 10 });
      const collection = loadCollection(db);
      expect(collection.items).toHaveLength(10);
      expect(collection.tags.size).toBe(10);
      const imported = collection.items.find(
        (item) => item.title === "TypeScript SQL" && item.id > 105,
      );
      expect(imported).toBeDefined();
      expect([...(imported?.tags ?? [])].sort((a, b) => a - b)).toEqual([3, 8]);

      const partial = importBookmarks(db, config, {
        format: "json",
        content_base64: Buffer.from(
          JSON.stringify({
            tags: [{ path: "New/Folder" }],
            bookmarks: [
              { title: "Valid", url: "https://ok.example/", tags: ["New/Folder"] },
              { title: "Bad", url: "ftp://nope" },
            ],
          }),
        ).toString("base64"),
      });
      expect(partial).toEqual({ imported: 1, skipped: 1, tags: 1 });
    }),
  );

  test(
    "HTML import creates folder tags, default tag and named tags",
    withFixture(({ db, config }) => {
      const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
      <DL><p>
        <DT><H3>Dev</H3>
        <DL><p>
          <DT><A HREF="https://one.example/" TAGS="alpha, beta">One</A>
          <DT><H3>Tools</H3>
          <DL><p>
            <DT><A HREF="https://two.example/?x=1&amp;y=2">Two &amp; more</A>
            <DT><A HREF="javascript:alert(1)">bad</A>
          </DL><p>
        </DL><p>
        <DT><A HREF="https://three.example/">Three</A>
      </DL><p>`;
      const result = importBookmarks(db, config, {
        format: "html",
        source_name: "browser",
        content_base64: Buffer.from(html, "utf8").toString("base64"),
      });
      expect(result.imported).toBe(3);
      expect(result.skipped).toBe(1);
      const collection = loadCollection(db);
      const one = collection.items.find((item) => item.url === "https://one.example/");
      expect(one?.tags.map((id) => collection.paths.get(id))).toContain("Imported from browser");
      expect(one?.tags.map((id) => collection.paths.get(id))).toContain("Dev");
      expect(one?.tags.map((id) => collection.paths.get(id))).toContain("alpha");
      expect(one?.tags.map((id) => collection.paths.get(id))).toContain("beta");
      const two = collection.items.find((item) => item.url === "https://two.example/?x=1&y=2");
      expect(two?.title).toBe("Two & more");
      expect(two?.tags.map((id) => collection.paths.get(id))).toContain("Dev/Tools");
      const three = collection.items.find((item) => item.url === "https://three.example/");
      expect(three?.tags.map((id) => collection.paths.get(id))).toEqual(["Imported from browser"]);

      expect(() =>
        importBookmarks(db, config, {
          format: "html",
          source_name: "browser",
          content_base64: Buffer.from("<p>none</p>").toString("base64"),
        }),
      ).toThrow(PzzLinkError);
      expect(() =>
        importBookmarks(db, config, {
          format: "html",
          source_name: "evil",
          content_base64: Buffer.from(html).toString("base64"),
        }),
      ).toThrow(PzzLinkError);
    }),
  );

  test(
    "importBookmarks validates inputs, refuses local paths by default and rejects bad data",
    withFixture(({ db, config, dir }) => {
      expect(() => importBookmarks(db, config, { format: "json" })).toThrow(PzzLinkError);
      expect(() => importBookmarks(db, config, { format: "nope", content_base64: "e30=" })).toThrow(
        PzzLinkError,
      );
      expect(() => importBookmarks(db, config, { format: "json", content_base64: "!!!" })).toThrow(
        PzzLinkError,
      );
      expect(() =>
        importBookmarks(db, config, {
          format: "json",
          content_base64: Buffer.from("not json").toString("base64"),
        }),
      ).toThrow(PzzLinkError);
      expect(() =>
        importBookmarks(db, config, {
          format: "json",
          content_base64: Buffer.from("[]").toString("base64"),
        }),
      ).toThrow(PzzLinkError);
      expect(() => importBookmarks(db, config, { format: "json", path: "/etc/passwd" })).toThrow(
        PzzLinkError,
      );

      const file = join(dir, "import.json");
      writeFileSync(
        file,
        JSON.stringify({
          tags: [],
          bookmarks: [{ title: "From file", url: "https://file.example/" }],
        }),
      );
      expect(() =>
        importBookmarks(db, { ...config, allowLocalPaths: false }, { format: "json", path: file }),
      ).toThrow(PzzLinkError);
      const fromFile = importBookmarks(
        db,
        { ...config, allowLocalPaths: true },
        { format: "json", path: file },
      );
      expect(fromFile.imported).toBe(1);
      expect(() =>
        importBookmarks(
          db,
          { ...config, allowLocalPaths: true },
          { format: "json", path: join(dir, "missing.json") },
        ),
      ).toThrow(PzzLinkError);
    }),
  );
});

describe("withTransaction guard", () => {
  test(
    "rejects async and promise-returning callbacks without leaving a transaction open",
    withFixture(({ db }) => {
      const asyncCallback = (async () => {
        db.query("UPDATE items SET title = 'should not run' WHERE id = 101").run();
      }) as unknown as () => void;
      expect(() => withTransaction(db, asyncCallback)).toThrow(/synchronous/);
      expect(() => withTransaction(db, () => Promise.resolve())).toThrow(/synchronous/);
      expect(db.inTransaction).toBe(false);
      expect(getBookmark(db, { id: 101 }).title).toBe("TypeScript SQL");
    }),
  );
});
