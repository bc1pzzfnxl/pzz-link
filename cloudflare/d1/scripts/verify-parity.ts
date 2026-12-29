#!/usr/bin/env bun
/**
 * Offline parity check: read a source SQLite DB, build the D1 seed, apply
 * migrations + seed to a local D1-compatible adapter (bun:sqlite), then compare
 * the full collection snapshot and derived tag paths against the Bun domain.
 *
 * Usage:
 *   bun cloudflare/d1/scripts/verify-parity.ts \
 *     --source /path/to/pzz-link.db [--expect-items 412 --expect-tags 103 --expect-links 420]
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { loadCollection } from "../../../src/domain/collection.ts";
import { loadCollectionD1 } from "../src/repository.ts";
import { canonicalSnapshot, snapshotCounts, snapshotDigest } from "../src/snapshot.ts";
import { buildSeedSql, D1_LIMITS } from "../src/sql-export.ts";
import { LocalD1Database } from "./lib/local-d1.ts";
import { readSourceSnapshot } from "./lib/source-sqlite.ts";

const MIGRATIONS_DIR = join(import.meta.dir, "..", "migrations");

function argValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

function collectionToSnapshot(collection: ReturnType<typeof loadCollection>) {
  return {
    items: collection.items.map(({ tags: _tags, ...row }) => row),
    tags: [...collection.tags.values()],
    links: collection.items.flatMap((item) =>
      item.tags.map((tagId) => ({ item_id: item.id, tag_id: tagId })),
    ),
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const sourcePath = resolve(
    argValue(argv, "--source") ?? process.env.PZZ_LINK_SOURCE_DB ?? "",
  );
  if (!sourcePath || sourcePath === resolve("")) {
    throw new Error("Missing --source <sqlite-db> (or PZZ_LINK_SOURCE_DB)");
  }
  const audit = readSourceSnapshot(sourcePath);
  if (audit.integrity !== "ok") throw new Error(`integrity_check failed: ${audit.integrity}`);
  if (audit.foreignKeyViolations > 0) {
    throw new Error(`foreign_key_check found ${audit.foreignKeyViolations} violation(s)`);
  }

  const { sql, stats } = await buildSeedSql(audit.snapshot, {
    sourceLabel: "pzz-link.db",
    generatedAt: "verify-parity",
  });

  const d1 = new LocalD1Database();
  try {
    for (const file of readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith(".sql")).sort()) {
      d1.applySql(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
    }
    d1.applySql(sql);
    const d1Collection = await loadCollectionD1(d1);
    const d1Snapshot = collectionToSnapshot(d1Collection);
    const sourceCanonical = canonicalSnapshot(audit.snapshot);
    const d1Canonical = canonicalSnapshot(d1Snapshot);
    const sourceDigest = await snapshotDigest(audit.snapshot);
    const d1Digest = await snapshotDigest(d1Snapshot);

    const sourceDb = new Database(sourcePath, { readonly: true });
    let bunCanonical: string;
    try {
      bunCanonical = canonicalSnapshot(collectionToSnapshot(loadCollection(sourceDb)));
    } finally {
      sourceDb.close();
    }

    const counts = snapshotCounts(audit.snapshot);
    const expectedItems = argValue(argv, "--expect-items");
    const expectedTags = argValue(argv, "--expect-tags");
    const expectedLinks = argValue(argv, "--expect-links");
    const expectations = [
      ["items", counts.items, expectedItems],
      ["tags", counts.tags, expectedTags],
      ["links", counts.links, expectedLinks],
    ] as const;
    const countMismatches = expectations
      .filter(([, actual, expected]) => expected !== undefined && Number(expected) !== actual)
      .map(([name, actual, expected]) => `${name}: expected ${expected}, got ${actual}`);

    const checks = {
      source_integrity_ok: audit.integrity === "ok",
      source_foreign_keys_ok: audit.foreignKeyViolations === 0,
      snapshot_equal: sourceCanonical === d1Canonical,
      digest_equal: sourceDigest === d1Digest && sourceDigest === stats.digest,
      derived_collection_equal: bunCanonical === d1Canonical,
      counts_match_expectations: countMismatches.length === 0,
      no_users_table: !(
        d1.raw
          .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'")
          .all() as unknown[]
      ).length,
      d1_foreign_keys_ok:
        (d1.raw.query("PRAGMA foreign_key_check").all() as unknown[]).length === 0,
      row_limit_ok: stats.maxRowBytes <= D1_LIMITS.maxRowBytes,
      statement_limit_ok: stats.maxStatementBytes <= D1_LIMITS.maxSqlStatementBytes,
    };
    const ok = Object.values(checks).every(Boolean);
    const report = {
      ok,
      source: sourcePath,
      counts,
      users_rows_omitted: audit.usersRows,
      source_bytes: audit.fileBytes,
      seed: {
        statements: stats.statements,
        sql_bytes: stats.sqlBytes,
        max_statement_bytes: stats.maxStatementBytes,
        max_row_bytes: stats.maxRowBytes,
        max_row_table: stats.maxRowTable,
        max_row_id: stats.maxRowId,
      },
      canonical_sha256: sourceDigest,
      d1_sha256: d1Digest,
      checks,
      count_mismatches: countMismatches,
      d1_batch_calls: d1.batchCalls,
    };
    console.log(JSON.stringify(report, null, 2));
    if (!ok) process.exitCode = 1;
  } finally {
    d1.close();
  }
}

main().catch((error) => {
  console.error(`verify-parity: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
