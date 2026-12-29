/**
 * Local integration Worker used by scripts/verify-local-d1.mjs with
 * `wrangler dev --local`. It exercises the real D1 binding (not the bun:sqlite
 * adapter): schema/seed parity on DB and batch semantics on PROBE.
 */
import type { Collection } from "../../../src/domain/types.ts";
import type { D1Database } from "../src/d1-types.ts";
import { insertItemD1, loadCollectionD1 } from "../src/repository.ts";
import { canonicalSnapshot, snapshotDigest, type Snapshot } from "../src/snapshot.ts";

type Env = { DB: D1Database; PROBE: D1Database };

function collectionToSnapshot(collection: Collection): Snapshot {
  return {
    items: collection.items.map(({ tags: _tags, ...row }) => row),
    tags: [...collection.tags.values()],
    links: collection.items.flatMap((item) =>
      item.tags.map((tagId) => ({ item_id: item.id, tag_id: tagId })),
    ),
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function verify(db: D1Database): Promise<Record<string, unknown>> {
  const collection = await loadCollectionD1(db);
  const snapshot = collectionToSnapshot(collection);
  return {
    counts: {
      items: snapshot.items.length,
      tags: snapshot.tags.length,
      links: snapshot.links.length,
    },
    canonical_sha256: await snapshotDigest(snapshot),
    canonical_bytes: canonicalSnapshot(snapshot).length,
    tag_paths: collection.paths.size,
    root_children: collection.children.get(0)?.length ?? 0,
  };
}

async function batchCheck(db: D1Database): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const tagResult = await db.batch([
    db
      .prepare(
        "INSERT INTO tags (title, description, color, parent, pinned, created_at) VALUES (?, '', 'gray', 0, 0, ?)",
      )
      .bind("ProbeTag", "2026-01-01 00:00:00"),
  ]);
  const tagId = Number(tagResult[0]?.meta.last_row_id ?? 0);
  const itemId = await insertItemD1(
    db,
    {
      title: "ProbeItem",
      description: "",
      url: "https://example.com/probe",
      comments: "",
      image: "",
      created_at: "2026-01-01 00:00:00",
    },
    [tagId],
  );
  const links = await db
    .prepare("SELECT tag_id FROM items_tags WHERE item_id = ? ORDER BY tag_id")
    .bind(itemId)
    .all();
  out.insert = { tagId, itemId, links: links.results.length };

  let rollbackError = "";
  try {
    await db.batch([
      db
        .prepare(
          "INSERT INTO items (title, description, url, comments, image, created_at) VALUES (?, '', ?, '', '', ?)",
        )
        .bind("RollbackProbe", "https://example.com/rollback-probe", "2026-01-01 00:00:00"),
      db
        .prepare(
          "INSERT INTO items_tags (item_id, tag_id) SELECT (SELECT MAX(id) FROM items), ?",
        )
        .bind(999999),
    ]);
  } catch (error) {
    rollbackError = message(error);
  }
  const rollbackCount = await db
    .prepare("SELECT COUNT(*) AS c FROM items WHERE title = 'RollbackProbe'")
    .first<{ c: number }>();
  out.rollback = { error: rollbackError, remaining: Number(rollbackCount?.c ?? -1) };

  let paramsError = "";
  try {
    const placeholders = Array.from({ length: 101 }, () => "?").join(",");
    await db
      .prepare(`SELECT COUNT(*) AS c FROM items WHERE id IN (${placeholders})`)
      .bind(...Array.from({ length: 101 }, (_, index) => index + 1))
      .first();
  } catch (error) {
    paramsError = message(error);
  }
  out.params101 = paramsError;

  let likeError = "";
  try {
    await db
      .prepare("SELECT ? LIKE ? AS m")
      .bind("x".repeat(60), `%${"a".repeat(60)}%`)
      .first();
  } catch (error) {
    likeError = message(error);
  }
  out.like60 = likeError;

  const jsonEach = await db.batch([
    db
      .prepare("DELETE FROM items_tags WHERE item_id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(Array.from({ length: 150 }, (_, index) => index + 1))),
  ]);
  out.jsonEach150 = jsonEach[0]?.success === true;
  return out;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/verify") return Response.json(await verify(env.DB));
    if (pathname === "/batch-check") return Response.json(await batchCheck(env.PROBE));
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};
