/**
 * Offline R2 import planner (runs locally with Bun, never inside the Worker).
 *
 * Reads a Faved SQLite database and its image cache directory, then writes a
 * JSONL manifest describing which cached file maps to which private R2 key.
 * It does not upload anything: the operator feeds the manifest to
 * `wrangler r2 object put` (see cloudflare/docs/web-r2.md).
 *
 * Usage:
 *   bun cloudflare/web/scripts/plan-r2-import.ts \
 *     --db /path/to/faved.db --image-dir /path/to/img --out r2-import.jsonl
 */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONTENT_TYPES, imageObjectKey } from "../src/images.ts";
import { detectImageType, type ImageExtension } from "../src/ssrf.ts";

export type ImportEntry = {
  key: string;
  file: string;
  contentType: string;
  size: number;
};

export type ImportPlan = {
  entries: ImportEntry[];
  missing: number[];
  unsupported: number[];
  oversized: number[];
  totalBytes: number;
};

function md5(value: string): string {
  return createHash("md5").update(value).digest("hex");
}

export async function planR2Import(options: {
  dbPath: string;
  imageDir: string;
  maxBytes?: number;
}): Promise<ImportPlan> {
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  const db = new Database(options.dbPath, { readonly: true });
  const plan: ImportPlan = {
    entries: [],
    missing: [],
    unsupported: [],
    oversized: [],
    totalBytes: 0,
  };
  try {
    const rows = db
      .query("SELECT id, image FROM items WHERE image IS NOT NULL AND image <> '' ORDER BY id")
      .all() as Array<{ id: number; image: string }>;
    for (const row of rows) {
      const id = Number(row.id);
      const imageUrl = String(row.image);
      const directory = join(options.imageDir, String(id));
      const prefix = `${md5(imageUrl)}.`;
      let file: string | null = null;
      if (existsSync(directory)) {
        for (const name of readdirSync(directory)) {
          if (!name.startsWith(prefix)) continue;
          const extension = name.slice(prefix.length).toLowerCase();
          if (!(extension in CONTENT_TYPES)) continue;
          const candidate = join(directory, name);
          if (statSync(candidate).isFile()) {
            file = candidate;
            break;
          }
        }
      }
      if (!file) {
        plan.missing.push(id);
        continue;
      }
      const bytes = new Uint8Array(readFileSync(file));
      if (bytes.byteLength > maxBytes) {
        plan.oversized.push(id);
        continue;
      }
      const detected = detectImageType(bytes);
      if (!detected) {
        plan.unsupported.push(id);
        continue;
      }
      const extension = detected as ImageExtension;
      plan.entries.push({
        key: await imageObjectKey(id, imageUrl),
        file,
        contentType: CONTENT_TYPES[extension],
        size: bytes.byteLength,
      });
      plan.totalBytes += bytes.byteLength;
    }
  } finally {
    db.close();
  }
  return plan;
}

function argValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  return args[index + 1];
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const dbPath = argValue(args, "--db");
  const imageDir = argValue(args, "--image-dir");
  const out = argValue(args, "--out");
  const maxBytes = Number(argValue(args, "--max-bytes") ?? String(8 * 1024 * 1024));
  if (!dbPath || !imageDir || !out) {
    console.error(
      "usage: bun plan-r2-import.ts --db <faved.db> --image-dir <img> --out <manifest.jsonl> [--max-bytes N]",
    );
    process.exit(1);
  }
  const plan = await planR2Import({ dbPath, imageDir, maxBytes });
  writeFileSync(out, `${plan.entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  console.log(
    JSON.stringify({
      out,
      entries: plan.entries.length,
      missing: plan.missing.length,
      unsupported: plan.unsupported.length,
      oversized: plan.oversized.length,
      totalBytes: plan.totalBytes,
    }),
  );
}
