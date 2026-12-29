#!/usr/bin/env bun
/**
 * Export the three bookmark tables from a Faved/pzz-link SQLite database into
 * a D1-importable SQL seed (data only, no users, no schema, no BEGIN/COMMIT).
 *
 * Usage:
 *   bun cloudflare/d1/scripts/export-import-sql.ts \
 *     --source /path/to/pzz-link.db \
 *     --out cloudflare/d1/.artifacts/pzz-link-seed.sql
 *
 * The output contains personal bookmark data: keep it out of git (the
 * cloudflare/d1/.artifacts directory is ignored) and delete it after import.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildSeedSql } from "../src/sql-export.ts";
import { readSourceSnapshot } from "./lib/source-sqlite.ts";

type Args = {
  source: string;
  out: string;
  manifest: string;
  label: string;
};

function parseArgs(argv: string[]): Args {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      values.set(key, "true");
    } else {
      values.set(key, next);
      index += 1;
    }
  }
  const source = values.get("source") ?? process.env.PZZ_LINK_SOURCE_DB ?? "";
  if (!source) {
    throw new Error("Missing --source <sqlite-db> (or PZZ_LINK_SOURCE_DB)");
  }
  const out = resolve(values.get("out") ?? "cloudflare/d1/.artifacts/pzz-link-seed.sql");
  const manifest = resolve(values.get("manifest") ?? `${out}.manifest.json`);
  return { source: resolve(source), out, manifest, label: values.get("label") ?? "pzz-link SQLite" };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const audit = readSourceSnapshot(args.source);
  if (audit.integrity !== "ok") {
    throw new Error(`Source integrity_check failed: ${audit.integrity}`);
  }
  if (audit.foreignKeyViolations > 0) {
    throw new Error(`Source has ${audit.foreignKeyViolations} foreign key violation(s)`);
  }
  const { sql, stats } = await buildSeedSql(audit.snapshot, {
    sourceLabel: args.label,
    generatedAt: new Date().toISOString(),
  });
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, sql, "utf8");
  const manifest = {
    generated_at: new Date().toISOString(),
    source_label: args.label,
    source_bytes: audit.fileBytes,
    source_tables: audit.tables,
    users_rows_omitted: audit.usersRows,
    counts: stats.counts,
    statements: stats.statements,
    sql_bytes: stats.sqlBytes,
    max_statement_bytes: stats.maxStatementBytes,
    max_row_bytes: stats.maxRowBytes,
    max_row_table: stats.maxRowTable,
    max_row_id: stats.maxRowId,
    canonical_sha256: stats.digest,
    limits: {
      max_bound_parameters: 100,
      max_row_bytes: 2_000_000,
      max_sql_statement_bytes: 100_000,
      max_like_pattern_bytes: 50,
    },
  };
  writeFileSync(args.manifest, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(
    JSON.stringify(
      {
        ok: true,
        out: args.out,
        manifest: args.manifest,
        counts: stats.counts,
        users_omitted: audit.usersRows,
        statements: stats.statements,
        sql_bytes: stats.sqlBytes,
        max_statement_bytes: stats.maxStatementBytes,
        max_row_bytes: stats.maxRowBytes,
        canonical_sha256: stats.digest,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(`export-import-sql: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
