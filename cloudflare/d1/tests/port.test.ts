import { describe, expect, test } from "bun:test";
import { loadCollection } from "../../../src/domain/collection.ts";
import { PzzLinkError } from "../../../src/domain/errors.ts";
import {
  addBookmark,
  deleteBookmarks,
  tagBookmarks,
  updateBookmark,
} from "../../../src/domain/items.ts";
import { createTag, deleteTag, updateTag } from "../../../src/domain/tags.ts";
import {
  addBookmarkD1,
  createTagD1,
  deleteBookmarksD1,
  deleteTagD1,
  loadCollectionD1,
  tagBookmarksD1,
  updateBookmarkD1,
  updateTagD1,
} from "../src/repository.ts";
import type { Snapshot } from "../src/snapshot.ts";
import { canonicalSnapshot } from "../src/snapshot.ts";
import { formatSqlInTimeZone, nowSqlParis } from "../src/time.ts";
import {
  bunSnapshot,
  collectionToSnapshot,
  createBunFixture,
  createD1Fixture,
} from "./fixture.ts";

const FIXED_NOW = "2026-02-01 12:00:00";
const d1Options = { now: () => FIXED_NOW };

function stripTimestamps(snapshot: Snapshot): Snapshot {
  return {
    items: snapshot.items.map((row) => ({ ...row, created_at: null, updated_at: null })),
    tags: snapshot.tags.map((row) => ({ ...row, created_at: null, updated_at: null })),
    links: snapshot.links,
  };
}

function canonicalWithoutTimestamps(snapshot: Snapshot): string {
  return canonicalSnapshot(stripTimestamps(snapshot));
}

async function d1Snapshot(db: Parameters<typeof loadCollectionD1>[0]) {
  return collectionToSnapshot(await loadCollectionD1(db));
}

async function withBoth(
  fn: (ctx: {
    bun: ReturnType<typeof createBunFixture>;
    d1: ReturnType<typeof createD1Fixture>;
  }) => Promise<void>,
): Promise<void> {
  const bun = createBunFixture();
  const d1 = createD1Fixture();
  try {
    await fn({ bun, d1 });
  } finally {
    bun.cleanup();
    d1.cleanup();
  }
}

describe("D1 repository parity with the Bun domain", () => {
  test("addBookmarkD1 matches addBookmark for dedupe, tag creation and validation", async () => {
    await withBoth(async ({ bun, d1 }) => {
      const duplicate = {
        url: "https://sqltype.example/?b=2&a=1&utm_campaign=z",
        fetch_metadata: false,
      };
      await expect(addBookmark(bun.db, bun.config, duplicate)).rejects.toMatchObject({
        code: "duplicate",
        details: { id: 103 },
      });
      await expect(addBookmarkD1(d1.db, duplicate, d1Options)).rejects.toMatchObject({
        code: "duplicate",
        details: { id: 103 },
      });

      const existingInput = { ...duplicate, dedupe: "return_existing" };
      expect(await addBookmark(bun.db, bun.config, existingInput)).toEqual(
        await addBookmarkD1(d1.db, existingInput, d1Options),
      );

      const createInput = {
        url: "https://example.org/new?utm_source=test",
        title: "New bookmark",
        description: "",
        comments: "my note",
        tags: ["Dev/Tooling/New", "Brand New Tag"],
        fetch_metadata: false,
        create_missing_tags: true,
      };
      const bunCreated = await addBookmark(bun.db, bun.config, createInput);
      const d1Created = await addBookmarkD1(d1.db, createInput, d1Options);
      expect(d1Created).toEqual(bunCreated);
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      const allowInput = {
        url: "https://sqltype.example/?b=2&a=1&utm_campaign=z",
        title: "Another copy",
        fetch_metadata: false,
        dedupe: "allow",
      };
      expect(await addBookmarkD1(d1.db, allowInput, d1Options)).toEqual(
        await addBookmark(bun.db, bun.config, allowInput),
      );
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      for (const bad of [
        { url: "ftp://example.com", fetch_metadata: false },
        { url: "https://example.com/x", fetch_metadata: false, dedupe: "nope" },
        {
          url: "https://example.com/x",
          fetch_metadata: false,
          tags: ["Nope/Tag"],
          create_missing_tags: false,
        },
      ]) {
        await expect(addBookmark(bun.db, bun.config, bad)).rejects.toBeInstanceOf(PzzLinkError);
        await expect(addBookmarkD1(d1.db, bad, d1Options)).rejects.toBeInstanceOf(PzzLinkError);
      }
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );
    });
  });

  test("updateBookmarkD1 matches updateBookmark for fields and tag replacement", async () => {
    await withBoth(async ({ bun, d1 }) => {
      const input = {
        id: 101,
        title: "Renamed",
        description: "New description",
        comments: "New note",
        image: "",
        tags: ["Dev/Tooling/Local Dev"],
        create_missing_tags: false,
      };
      const bunUpdated = await updateBookmark(bun.db, bun.config, input);
      const d1Updated = await updateBookmarkD1(d1.db, input, d1Options);
      expect({ ...d1Updated, updated_at: null }).toEqual({ ...bunUpdated, updated_at: null });
      expect(d1Updated.updated_at).toBe(FIXED_NOW);
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      const untouchedTags = { url: "https://example.com/font", title: "Design Font v2" };
      expect(
        await updateBookmarkD1(d1.db, untouchedTags, d1Options),
      ).toMatchObject({ title: "Design Font v2", tag_ids: [6] });
      await updateBookmark(bun.db, bun.config, untouchedTags);
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      const cleared = { id: 102, tags: [] };
      expect((await updateBookmarkD1(d1.db, cleared, d1Options)).tag_ids).toEqual([]);
      await updateBookmark(bun.db, bun.config, cleared);
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      for (const bad of [{ id: 101, title: "  " }, { id: 101, new_url: "notaurl" }, {}]) {
        await expect(updateBookmark(bun.db, bun.config, bad)).rejects.toMatchObject({
          code: "validation",
        });
        await expect(updateBookmarkD1(d1.db, bad, d1Options)).rejects.toMatchObject({
          code: "validation",
        });
      }
    });
  });

  test("tagBookmarksD1 matches add, remove and replace semantics", async () => {
    await withBoth(async ({ bun, d1 }) => {
      const add = { ids: [101, 103], add: ["Design/Font"], create_missing: false };
      expect(await tagBookmarksD1(d1.db, add, d1Options)).toEqual(tagBookmarks(bun.db, add));
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      const remove = { ids: [101], remove: ["AI/Agents"] };
      expect(await tagBookmarksD1(d1.db, remove, d1Options)).toEqual(
        tagBookmarks(bun.db, remove),
      );
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      const replace = { ids: [101, 103], replace: ["AI"], create_missing: false };
      expect(await tagBookmarksD1(d1.db, replace, d1Options)).toEqual(
        tagBookmarks(bun.db, replace),
      );
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      for (const bad of [
        { ids: [], add: ["AI"] },
        { ids: [101] },
        { ids: [101], add: ["AI"], remove: ["Dev"] },
        { ids: [9999], add: ["AI"] },
        { ids: [101], add: ["Missing/Tag"], create_missing: false },
      ]) {
        expect(() => tagBookmarks(bun.db, bad)).toThrow(PzzLinkError);
        await expect(tagBookmarksD1(d1.db, bad, d1Options)).rejects.toBeInstanceOf(PzzLinkError);
      }
    });
  });

  test("deleteBookmarksD1 matches dry-run, missing ids and deletion", async () => {
    await withBoth(async ({ bun, d1 }) => {
      const dry = { ids: [101, 999] };
      expect(await deleteBookmarksD1(d1.db, dry)).toEqual(
        deleteBookmarks(bun.db, bun.config, dry),
      );

      const real = { ids: [101, 102], dry_run: false };
      expect(await deleteBookmarksD1(d1.db, real)).toEqual(
        deleteBookmarks(bun.db, bun.config, real),
      );
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      for (const bad of [{ ids: [] }, { ids: [999] }]) {
        expect(() => deleteBookmarks(bun.db, bun.config, bad)).toThrow(PzzLinkError);
        await expect(deleteBookmarksD1(d1.db, bad)).rejects.toBeInstanceOf(PzzLinkError);
      }
    });
  });

  test("createTagD1 matches createTag for ancestors, metadata and existing tags", async () => {
    await withBoth(async ({ bun, d1 }) => {
      const create = {
        title: "Dev/Tooling/New/Leaf",
        description: "A leaf",
        color: "aqua",
        pinned: true,
      };
      expect(await createTagD1(d1.db, create, d1Options)).toEqual(createTag(bun.db, create));
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      const parented = { title: "Child", parent: "Design" };
      expect(await createTagD1(d1.db, parented, d1Options)).toEqual(
        createTag(bun.db, parented),
      );
      const described = { title: "Tooling", parent: "Dev", description: "Tools" };
      expect(await createTagD1(d1.db, described, d1Options)).toEqual(
        createTag(bun.db, described),
      );
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      for (const bad of [{ title: "  " }, { title: "X", color: "neon" }]) {
        expect(() => createTag(bun.db, bad)).toThrow(PzzLinkError);
        await expect(createTagD1(d1.db, bad, d1Options)).rejects.toBeInstanceOf(PzzLinkError);
      }
    });
  });

  test("updateTagD1 matches rename, move, recolor, pin and conflict/cycle guards", async () => {
    await withBoth(async ({ bun, d1 }) => {
      const move = {
        tag: "Font",
        title: "Typography",
        parent: "Dev",
        color: "red",
        pinned: true,
      };
      expect(await updateTagD1(d1.db, move, d1Options)).toEqual(updateTag(bun.db, move));
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      for (const bad of [{ tag: 1, parent: 2 }, { tag: 1, parent: 1 }]) {
        expect(() => updateTag(bun.db, bad)).toThrow(PzzLinkError);
        await expect(updateTagD1(d1.db, bad, d1Options)).rejects.toBeInstanceOf(PzzLinkError);
      }

      const conflict = { tag: "Dev/Tooling/DB", title: "Local Dev" };
      expect(() => updateTag(bun.db, conflict)).toThrow(PzzLinkError);
      await expect(updateTagD1(d1.db, conflict, d1Options)).rejects.toMatchObject({
        code: "conflict",
      });
    });
  });

  test("deleteTagD1 matches dry-run, detach and delete_items", async () => {
    await withBoth(async ({ bun, d1 }) => {
      const dry = { tag: "Dev/Tooling/DB" };
      expect(await deleteTagD1(d1.db, dry)).toEqual(deleteTag(bun.db, dry));

      const detach = { tag: "Dev/Tooling/DB", dry_run: false };
      expect(await deleteTagD1(d1.db, detach)).toEqual(deleteTag(bun.db, detach));
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      const bunDeleted: number[] = [];
      const d1Deleted: number[] = [];
      const remove = { tag: "AI", mode: "delete_items", dry_run: false };
      expect(
        await deleteTagD1(d1.db, remove, {
          onDeleteItems: (ids) => {
            d1Deleted.push(...ids);
          },
        }),
      ).toEqual(
        deleteTag(bun.db, remove, {
          onDeleteItems: (ids) => {
            bunDeleted.push(...ids);
          },
        }),
      );
      expect(d1Deleted.sort()).toEqual(bunDeleted.sort());
      expect(canonicalWithoutTimestamps(await d1Snapshot(d1.db))).toBe(
        canonicalWithoutTimestamps(bunSnapshot(bun)),
      );

      expect(() => deleteTag(bun.db, { tag: "AI", mode: "destroy", dry_run: false })).toThrow(
        PzzLinkError,
      );
      await expect(
        deleteTagD1(d1.db, { tag: "AI", mode: "destroy", dry_run: false }),
      ).rejects.toBeInstanceOf(PzzLinkError);
    });
  });

  test("write operations use a bounded number of D1 batch calls", async () => {
    const { db, cleanup } = createD1Fixture();
    try {
      db.batchCalls = 0;
      await addBookmarkD1(
        db,
        { url: "https://example.com/bounded", title: "Bounded", tags: ["NewTag"] },
        d1Options,
      );
      expect(db.batchCalls).toBe(2); // read snapshot + write batch

      db.batchCalls = 0;
      await tagBookmarksD1(db, { ids: [101, 102], add: ["AI"] }, d1Options);
      expect(db.batchCalls).toBe(2);

      db.batchCalls = 0;
      await deleteBookmarksD1(db, { ids: [104], dry_run: false });
      expect(db.batchCalls).toBe(2);
    } finally {
      cleanup();
    }
  });

  test("nowSqlParis keeps the Europe/Paris wall clock used by the Bun app", () => {
    expect(formatSqlInTimeZone(new Date("2026-01-15T00:30:00Z"), "Europe/Paris")).toBe(
      "2026-01-15 01:30:00",
    );
    expect(formatSqlInTimeZone(new Date("2026-07-15T00:30:00Z"), "Europe/Paris")).toBe(
      "2026-07-15 02:30:00",
    );
    expect(nowSqlParis(new Date("2026-12-26T16:00:00Z"))).toBe("2026-12-26 17:00:00");
  });
});
